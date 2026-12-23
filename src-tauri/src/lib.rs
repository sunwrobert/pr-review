use serde::Deserialize;
use std::path::Path;
use std::sync::OnceLock;
use tauri::Manager;
use tokio::process::Command;

/// Everything a list row needs. Used where a handful of PRs are fetched by number or branch.
const QUEUE_FIELDS: &str = r#"
... on PullRequest {
  id number title url isDraft
  createdAt updatedAt additions deletions changedFiles
  headRefName headRefOid baseRefName reviewDecision
  latestOpinionatedReviews(last: 10) { nodes { state } }
  mergeQueueEntry { position state }
  author { login avatarUrl }
  repository { nameWithOwner }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
  stackEntry { position }
  stack { baseRefName entries(first: 100) { nodes { position pullRequest { state } } } }
}"#;

/// What `search` returns cheaply (~1.2 s per 100). Diff size, review decision, checks, queue and stack are what make a
/// search page take 8-14 s and 502 on big queues, so those come from parallel `nodes` batches instead.
const QUEUE_SEARCH_FIELDS: &str = r#"
... on PullRequest {
  id number title url isDraft
  createdAt updatedAt headRefName headRefOid baseRefName
  author { login avatarUrl }
  repository { nameWithOwner }
}"#;

/// Same cheap fields for `viewer.pullRequests` (which includes Enterprise `internal` repos that GitHub's `search` index omits).
const QUEUE_VIEWER_FIELDS: &str = r#"
  id number title url isDraft
  createdAt updatedAt headRefName headRefOid baseRefName
  author { login avatarUrl }
  repository { nameWithOwner isArchived }
"#;

const QUEUE_DETAIL_FIELDS: &str = r#"
... on PullRequest {
  id additions deletions changedFiles reviewDecision
  latestOpinionatedReviews(last: 10) { nodes { state } }
  mergeQueueEntry { position state }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
  stackEntry { position }
  stack { baseRefName entries(first: 100) { nodes { position pullRequest { state } } } }
}"#;

/// Only the two fields that can change without bumping `updatedAt` (a CI check finishing or a merge-queue move).
/// Unchanged PRs on refresh fetch just this in larger batches instead of re-reading diff size and review decision.
const QUEUE_LIVE_FIELDS: &str = r#"
... on PullRequest {
  id mergeQueueEntry { position state }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
}"#;

/// PRs per detail request: 16 fills the 12-slot pool cleanly on ~130-PR queues without hitting search-style 502s.
const QUEUE_DETAIL_BATCH: usize = 16;
const QUEUE_LIVE_BATCH: usize = 50;
const QUEUE_DETAIL_CACHE_LIMIT: usize = 2_000;
const ETAG_CACHE_LIMIT: usize = 64;
const ETAG_MAX_BODY_BYTES: usize = 2_000_000;
const IMAGE_CACHE_LIMIT: usize = 64;
const IMAGE_MAX_BYTES: usize = 12_000_000;
const IMAGE_CACHE_MAX_ENTRY_BYTES: usize = 2_000_000;

const MAX_MERGE_STATE_IDS: usize = 25;
const MAX_CHECK_TARGETS: usize = 25;
const MAX_EXCERPT_IDS: usize = 50;
const BODY_EXCERPT_CHARS: usize = 380;
const RULES_CACHE_TTL_SECS: u64 = 300;
/// 100 is GitHub's max for search; it adds only ~1 s per page versus 50 and halves page count for large queues.
const QUEUE_PAGE_SIZE: usize = 100;

const MAX_DIFF_FALLBACK_FILES: usize = 3000;
const DECISIONS_URL: &str = "https://openrouter.ai/api/alpha/decisions";
const EXTRACTIONS_URL: &str = "https://openrouter.ai/api/alpha/extractions";
const CHAT_URL: &str = "https://openrouter.ai/api/v1/chat/completions";
const MAX_GROUPING_REQUEST_BYTES: usize = 400_000;
const MAX_READINESS_STATE_BYTES: usize = 600_000;

static OPENROUTER_KEY: OnceLock<Option<String>> = OnceLock::new();

#[derive(Deserialize, Clone, Copy, Debug)]
#[serde(rename_all = "lowercase")]
pub enum QueueKind {
    Review,
    Mine,
    Involved,
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum MergeMethod {
    Squash,
    Merge,
    Rebase,
}

#[derive(Deserialize)]
struct PullFile {
    filename: String,
    previous_filename: Option<String>,
    status: String,
    patch: Option<String>,
}

fn gh_binary() -> &'static str {
    ["/opt/homebrew/bin/gh", "/usr/local/bin/gh", "/usr/bin/gh"]
        .into_iter()
        .find(|candidate| Path::new(candidate).exists())
        .unwrap_or("gh")
}

const GH_MAX_CONCURRENT: usize = 12;
const GH_RETRY_DELAYS_MS: [u64; 3] = [400, 1_200, 3_000];
const GITHUB_API: &str = "https://api.github.com";
const GITHUB_TIMEOUT_SECS: u64 = 25;
const GITHUB_CONNECT_TIMEOUT_SECS: u64 = 10;
const GH_TOKEN_TIMEOUT_SECS: u64 = 10;

/// Loopback-only API override for the offline `net_bench` harness; ignores non-loopback values so tokens never leak.
fn github_api_base() -> &'static str {
    static BASE: OnceLock<String> = OnceLock::new();
    BASE.get_or_init(|| {
        std::env::var("PR_REVIEW_GITHUB_API")
            .ok()
            .map(|raw| raw.trim().trim_end_matches('/').to_string())
            .filter(|url| url.starts_with("http://127.0.0.1:") || url.starts_with("http://localhost:"))
            .unwrap_or_else(|| GITHUB_API.to_string())
    })
}

/// gh's token, read once. Calling GitHub directly over one pooled HTTP/2 connection skips the ~440 ms `gh` process start
/// on every request; `gh` itself stays as the token source.
static GITHUB_TOKEN: tokio::sync::Mutex<Option<String>> = tokio::sync::Mutex::const_new(None);

async fn github_token() -> Result<String, String> {
    if github_api_base() != GITHUB_API {
        return Ok(std::env::var("PR_REVIEW_GITHUB_TOKEN").unwrap_or_else(|_| "bench-token".to_string()));
    }
    let mut cached = GITHUB_TOKEN.lock().await;
    if let Some(token) = cached.as_ref() {
        return Ok(token.clone());
    }
    let output = tokio::time::timeout(
        std::time::Duration::from_secs(GH_TOKEN_TIMEOUT_SECS),
        Command::new(gh_binary())
            .args(["auth", "token"])
            .env("GH_PROMPT_DISABLED", "1")
            .kill_on_drop(true)
            .output(),
    )
    .await
    .map_err(|_| format!("`gh auth token` timed out after {GH_TOKEN_TIMEOUT_SECS}s"))?
    .map_err(|error| format!("could not run gh: {error}"))?;
    let token = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if !output.status.success() || token.is_empty() || token.contains(char::is_whitespace) {
        return Err("GitHub sign-in missing; run `gh auth login`".to_string());
    }
    *cached = Some(token.clone());
    Ok(token)
}

async fn forget_github_token() {
    *GITHUB_TOKEN.lock().await = None;
}

static GITHUB_CLIENT: std::sync::RwLock<Option<reqwest::Client>> = std::sync::RwLock::new(None);

/// Builds an HTTP/2 client configured with aggressive keepalives so half-open sockets after macOS sleep fail fast.
fn build_github_client() -> reqwest::Client {
    reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(GITHUB_CONNECT_TIMEOUT_SECS))
        .timeout(std::time::Duration::from_secs(GITHUB_TIMEOUT_SECS))
        .tcp_keepalive(std::time::Duration::from_secs(20))
        .http2_keep_alive_interval(std::time::Duration::from_secs(15))
        .http2_keep_alive_timeout(std::time::Duration::from_secs(10))
        .http2_keep_alive_while_idle(true)
        .pool_idle_timeout(std::time::Duration::from_secs(45))
        .user_agent(concat!("pr-review/", env!("CARGO_PKG_VERSION")))
        .build()
        .expect("github client")
}

fn github_client() -> reqwest::Client {
    if let Ok(guard) = GITHUB_CLIENT.read() {
        if let Some(client) = guard.as_ref() {
            return client.clone();
        }
    }
    let client = build_github_client();
    if let Ok(mut guard) = GITHUB_CLIENT.write() {
        *guard = Some(client.clone());
    }
    client
}

/// Discards the pooled HTTP/2 client so retries and wake-from-sleep reconnects open fresh sockets instead of reusing zombie ones.
fn reset_github_client() {
    let fresh = build_github_client();
    if let Ok(mut guard) = GITHUB_CLIENT.write() {
        *guard = Some(fresh);
    }
}

/// Explicit soft-reconnect: drops stale HTTP/2 connections, cached token, ETag and ruleset caches without restarting the app.
#[tauri::command]
async fn reset_connections() -> Result<(), String> {
    reset_github_client();
    forget_github_token().await;
    if let Some(cache) = ETAG_CACHE.lock().await.as_mut() {
        cache.clear();
    }
    if let Some(cache) = RULES_CACHE.lock().await.as_mut() {
        cache.clear();
    }
    Ok(())
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Method {
    Get,
    Post,
    Put,
    Patch,
}

struct EtagEntry {
    etag: String,
    body: String,
    link: Option<String>,
    last_used: std::time::Instant,
}

static ETAG_CACHE: tokio::sync::Mutex<Option<std::collections::HashMap<String, EtagEntry>>> = tokio::sync::Mutex::const_new(None);

fn etag_cache_key(path: &str, accept: Option<&str>) -> String {
    format!("{}\0{}", path.trim_start_matches('/'), accept.unwrap_or("application/vnd.github+json"))
}

fn etag_store(cache: &mut std::collections::HashMap<String, EtagEntry>, key: String, etag: String, body: String, link: Option<String>) {
    if body.len() > ETAG_MAX_BODY_BYTES {
        return;
    }
    if cache.len() >= ETAG_CACHE_LIMIT && !cache.contains_key(&key) {
        if let Some(oldest) = cache.iter().min_by_key(|(_, entry)| entry.last_used).map(|(k, _)| k.clone()) {
            cache.remove(&oldest);
        }
    }
    cache.insert(key, EtagEntry { etag, body, link, last_used: std::time::Instant::now() });
}

/// Parses `page=N` from a GitHub `Link: <...page=N>; rel="last"` header for parallel REST pagination.
fn parse_last_page(link_header: &str) -> Option<usize> {
    for part in link_header.split(',') {
        if !part.contains("rel=\"last\"") {
            continue;
        }
        let url = part.split(';').next()?.trim().trim_start_matches('<').trim_end_matches('>');
        let query = url.split_once('?')?.1;
        for pair in query.split('&') {
            if let Some(value) = pair.strip_prefix("page=") {
                if let Ok(page) = value.parse::<usize>() {
                    return Some(page);
                }
            }
        }
    }
    None
}

struct GithubResponse {
    body: String,
    link: Option<String>,
}

/// One GitHub API call with gh's token. Reads retry gateway timeouts and dropped connections; writes never retry.
async fn github(method: Method, path: &str, body: Option<serde_json::Value>, accept: Option<&str>) -> Result<String, String> {
    github_response(method, path, body, accept).await.map(|response| response.body)
}

async fn github_response(method: Method, path: &str, body: Option<serde_json::Value>, accept: Option<&str>) -> Result<GithubResponse, String> {
    let is_read = method == Method::Get || body.as_ref().is_some_and(|value| value["query"].as_str().is_some_and(|query| !query.trim_start().starts_with("mutation")));
    let mut attempt = 0;
    let mut refreshed_token = false;
    loop {
        let result = {
            let _slot = GH_SLOTS.acquire().await.map_err(|error| error.to_string())?;
            github_once(method, path, body.as_ref(), accept).await
        };
        match result {
            Err(GithubError::Unauthorized) if !refreshed_token => {
                forget_github_token().await;
                refreshed_token = true;
            }
            Err(GithubError::Transport(message)) if is_read && attempt < GH_RETRY_DELAYS_MS.len() => {
                eprintln!("[github] {path} transport error -> {message}, resetting connection pool and retrying");
                reset_github_client();
                tokio::time::sleep(std::time::Duration::from_millis(GH_RETRY_DELAYS_MS[attempt])).await;
                attempt += 1;
            }
            Err(GithubError::Transport(message)) => {
                reset_github_client();
                return Err(message);
            }
            Err(GithubError::Retryable(message)) if is_read && attempt < GH_RETRY_DELAYS_MS.len() => {
                eprintln!("[github] {path} -> {message}, retrying");
                tokio::time::sleep(std::time::Duration::from_millis(GH_RETRY_DELAYS_MS[attempt])).await;
                attempt += 1;
            }
            Err(error) => return Err(error.into_message()),
            Ok(response) => return Ok(response),
        }
    }
}

enum GithubError {
    Unauthorized,
    Transport(String),
    Retryable(String),
    Fatal(String),
}

impl GithubError {
    fn into_message(self) -> String {
        match self {
            GithubError::Unauthorized => "GitHub sign-in expired; run `gh auth login`".to_string(),
            GithubError::Transport(message) | GithubError::Retryable(message) | GithubError::Fatal(message) => message,
        }
    }
}

async fn github_once(method: Method, path: &str, body: Option<&serde_json::Value>, accept: Option<&str>) -> Result<GithubResponse, GithubError> {
    let token = github_token().await.map_err(GithubError::Fatal)?;
    let trimmed_path = path.trim_start_matches('/');
    let url = format!("{}/{trimmed_path}", github_api_base());
    let cache_key = (method == Method::Get).then(|| etag_cache_key(trimmed_path, accept));
    let cached_etag = if let Some(key) = cache_key.as_deref() {
        ETAG_CACHE.lock().await.as_ref().and_then(|cache| cache.get(key).map(|entry| entry.etag.clone()))
    } else {
        None
    };
    let client = github_client();
    let builder = match method {
        Method::Get => client.get(&url),
        Method::Post => client.post(&url),
        Method::Put => client.put(&url),
        Method::Patch => client.patch(&url),
    };
    let mut request = builder
        .bearer_auth(token)
        .header("X-GitHub-Api-Version", "2022-11-28")
        .header("Accept", accept.unwrap_or("application/vnd.github+json"));
    if let Some(etag) = cached_etag {
        request = request.header("If-None-Match", etag);
    }
    if let Some(body) = body {
        request = request.header("Content-Type", "application/json").body(body.to_string());
    }
    let response = request.send().await.map_err(|error| {
        let is_fatal_local = error.is_builder() || error.is_redirect();
        let message = error.without_url().to_string();
        if is_fatal_local { GithubError::Fatal(message) } else { GithubError::Transport(message) }
    })?;
    let status = response.status();
    if status.as_u16() == 304 {
        if let Some(key) = cache_key.as_deref() {
            let mut guard = ETAG_CACHE.lock().await;
            if let Some(entry) = guard.as_mut().and_then(|cache| cache.get_mut(key)) {
                entry.last_used = std::time::Instant::now();
                return Ok(GithubResponse { body: entry.body.clone(), link: entry.link.clone() });
            }
        }
    }
    let etag = response.headers().get("etag").and_then(|value| value.to_str().ok()).map(str::to_string);
    let link = response.headers().get("link").and_then(|value| value.to_str().ok()).map(str::to_string);
    let text = response.text().await.map_err(|error| GithubError::Transport(error.without_url().to_string()))?;
    if status.is_success() {
        if trimmed_path == "graphql" {
            if let Some(message) = graphql_errors_only(&text) {
                return Err(classify_graphql_error(message));
            }
        }
        if let (Some(key), Some(etag)) = (cache_key, etag) {
            let mut guard = ETAG_CACHE.lock().await;
            let cache = guard.get_or_insert_with(std::collections::HashMap::new);
            etag_store(cache, key, etag, text.clone(), link.clone());
        }
        return Ok(GithubResponse { body: text, link });
    }
    let detail = github_error_detail(&text);
    match status.as_u16() {
        401 => Err(GithubError::Unauthorized),
        502..=504 => Err(GithubError::Retryable(format!("HTTP {status}: {detail}"))),
        _ => Err(GithubError::Fatal(format!("HTTP {status}: {detail}"))),
    }
}

/// Extracts GitHub's human-readable error message from either standard REST (`{ message }`) or `merge-async` (`{ details: { message } }`).
fn github_error_detail(text: &str) -> String {
    serde_json::from_str::<serde_json::Value>(text)
        .ok()
        .and_then(|value| {
            value["message"]
                .as_str()
                .or_else(|| value["details"]["message"].as_str())
                .map(str::to_string)
        })
        .unwrap_or_else(|| text.chars().take(200).collect())
}

/// GraphQL reports failures in a 200 body. A response with no data at all is an error; partial data is returned as is.
fn graphql_errors_only(text: &str) -> Option<String> {
    let value: serde_json::Value = serde_json::from_str(text).ok()?;
    let message = value["errors"][0]["message"].as_str()?;
    value["data"].is_null().then(|| message.to_string())
}

fn classify_graphql_error(message: String) -> GithubError {
    let lower = message.to_ascii_lowercase();
    if lower.contains("timeout") || lower.contains("something went wrong") || lower.contains("try again") {
        GithubError::Retryable(message)
    } else {
        GithubError::Fatal(message)
    }
}

/// Mutations go through the same client; `github` sees the leading `mutation` and never retries them.
async fn graphql_mutation(query: &str, variables: serde_json::Value) -> Result<String, String> {
    debug_assert!(query.trim_start().starts_with("mutation"));
    graphql(query, variables).await
}

async fn graphql(query: &str, variables: serde_json::Value) -> Result<String, String> {
    github(Method::Post, "graphql", Some(serde_json::json!({ "query": query, "variables": variables })), None).await
}

static GH_SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(GH_MAX_CONCURRENT);

fn is_safe_segment(segment: &str) -> bool {
    !segment.is_empty()
        && !segment.starts_with('-')
        && segment.len() <= 100
        && segment.chars().all(|character| character.is_ascii_alphanumeric() || matches!(character, '-' | '_' | '.'))
}

fn validate_repo(repo: &str) -> Result<(), String> {
    match repo.split_once('/') {
        Some((owner, name)) if is_safe_segment(owner) && is_safe_segment(name) => Ok(()),
        _ => Err(format!("invalid repository: {repo}")),
    }
}

fn search_query(kind: QueueKind) -> &'static str {
    match kind {
        QueueKind::Review => "is:pr is:open archived:false review-requested:@me sort:updated-desc",
        QueueKind::Mine => "is:pr is:open archived:false author:@me sort:updated-desc",
        QueueKind::Involved => "is:pr is:open archived:false involves:@me sort:updated-desc",
    }
}

fn search_query_asc(kind: QueueKind) -> &'static str {
    match kind {
        QueueKind::Review => "is:pr is:open archived:false review-requested:@me sort:updated-asc",
        QueueKind::Mine => "is:pr is:open archived:false author:@me sort:updated-asc",
        QueueKind::Involved => "is:pr is:open archived:false involves:@me sort:updated-asc",
    }
}

fn extract_search_nodes(page: &serde_json::Value) -> Vec<serde_json::Value> {
    page["data"]["search"]["nodes"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|node| node["id"].is_string())
        .collect()
}

fn extract_viewer_pull_nodes(page: &serde_json::Value) -> Vec<serde_json::Value> {
    page["data"]["viewer"]["pullRequests"]["nodes"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|node| node["id"].is_string() && node["repository"]["isArchived"].as_bool() != Some(true))
        .collect()
}

#[derive(Clone)]
struct CachedPullDetail {
    updated_at: String,
    head_ref_oid: String,
    base_ref_name: String,
    has_stack: bool,
    fields: serde_json::Map<String, serde_json::Value>,
}

static QUEUE_DETAIL_CACHE: tokio::sync::Mutex<Option<std::collections::HashMap<String, CachedPullDetail>>> = tokio::sync::Mutex::const_new(None);

const STATIC_DETAIL_KEYS: [&str; 6] = ["additions", "deletions", "changedFiles", "reviewDecision", "stackEntry", "stack"];

/// GitHub leaves `reviewDecision` null on repos without a branch-protection review rule even after reviewers approve.
/// Derive `APPROVED` / `CHANGES_REQUESTED` from `latestOpinionatedReviews` only when `reviewDecision` is null, and drop the helper field.
fn normalize_review_decision(node: &mut serde_json::Value) {
    let Some(obj) = node.as_object_mut() else { return };
    let opinionated = obj.remove("latestOpinionatedReviews");
    let has_decision = obj.get("reviewDecision").and_then(serde_json::Value::as_str).is_some();
    if has_decision {
        return;
    }
    let Some(reviews) = opinionated.as_ref().and_then(|value| value["nodes"].as_array()) else {
        return;
    };
    let mut approved = false;
    for review in reviews {
        match review["state"].as_str() {
            Some("CHANGES_REQUESTED") => {
                obj.insert("reviewDecision".to_string(), serde_json::Value::String("CHANGES_REQUESTED".to_string()));
                return;
            }
            Some("APPROVED") => approved = true,
            _ => {}
        }
    }
    if approved {
        obj.insert("reviewDecision".to_string(), serde_json::Value::String("APPROVED".to_string()));
    }
}

/// Splits search nodes into PRs needing full detail hydration vs unchanged non-stacked PRs that only need live queue/check state.
fn partition_for_hydration(
    cache: &std::collections::HashMap<String, CachedPullDetail>,
    nodes: &[serde_json::Value],
) -> (Vec<String>, Vec<String>) {
    let mut full_ids = Vec::new();
    let mut live_ids = Vec::new();
    for node in nodes {
        let Some(id) = node["id"].as_str() else { continue };
        let updated_at = node["updatedAt"].as_str().unwrap_or("");
        let head_ref_oid = node["headRefOid"].as_str().unwrap_or("");
        let base_ref_name = node["baseRefName"].as_str().unwrap_or("");
        let reusable = cache.get(id).is_some_and(|cached| {
            !cached.has_stack
                && cached.updated_at == updated_at
                && !head_ref_oid.is_empty()
                && cached.head_ref_oid == head_ref_oid
                && cached.base_ref_name == base_ref_name
        });
        if reusable {
            live_ids.push(id.to_string());
        } else {
            full_ids.push(id.to_string());
        }
    }
    (full_ids, live_ids)
}

async fn spawn_detail_batches(
    details: &mut tokio::task::JoinSet<(bool, Result<String, String>)>,
    detail_query: &str,
    live_query: &str,
    nodes: &[serde_json::Value],
) {
    let (full_ids, live_ids) = {
        let guard = QUEUE_DETAIL_CACHE.lock().await;
        match guard.as_ref() {
            Some(cache) => partition_for_hydration(cache, nodes),
            None => (nodes.iter().filter_map(|node| node["id"].as_str().map(str::to_string)).collect(), Vec::new()),
        }
    };
    for batch in full_ids.chunks(QUEUE_DETAIL_BATCH) {
        let (query, ids) = (detail_query.to_string(), batch.to_vec());
        details.spawn(async move { (true, graphql(&query, serde_json::json!({ "ids": ids })).await) });
    }
    for batch in live_ids.chunks(QUEUE_LIVE_BATCH) {
        let (query, ids) = (live_query.to_string(), batch.to_vec());
        details.spawn(async move { (false, graphql(&query, serde_json::json!({ "ids": ids })).await) });
    }
}

/// Fetches all non-archived open PRs authored by the viewer via `viewer.pullRequests` (parallel DESC + ASC page 1).
/// Unlike `search(author:@me)`, this includes Enterprise `internal` repos in sibling orgs (e.g. `OpenRouterIncubator/ori`).
async fn fetch_viewer_open_pulls(
    details: &mut tokio::task::JoinSet<(bool, Result<String, String>)>,
    detail_query: &str,
    live_query: &str,
    seen: &mut std::collections::HashSet<String>,
) -> Result<Vec<serde_json::Value>, String> {
    let query = format!(
        "query($cursor: String, $dir: OrderDirection!) {{ viewer {{ pullRequests(states: OPEN, first: {QUEUE_PAGE_SIZE}, after: $cursor, orderBy: {{ field: UPDATED_AT, direction: $dir }}) {{ totalCount pageInfo {{ hasNextPage endCursor }} nodes {{ {QUEUE_VIEWER_FIELDS} }} }} }} }}"
    );
    let asc_task = {
        let q = query.clone();
        tokio::spawn(async move { graphql(&q, serde_json::json!({ "cursor": serde_json::Value::Null, "dir": "ASC" })).await })
    };
    let desc_raw = graphql(&query, serde_json::json!({ "cursor": serde_json::Value::Null, "dir": "DESC" })).await?;
    let first_page: serde_json::Value = serde_json::from_str(&desc_raw).map_err(|error| format!("invalid viewer pulls response: {error}"))?;
    let first_conn = &first_page["data"]["viewer"]["pullRequests"];
    let total_count = first_conn["totalCount"].as_u64().unwrap_or(0) as usize;
    let mut cursor = first_conn["pageInfo"]["endCursor"].as_str().map(str::to_string);
    let mut has_next = first_conn["pageInfo"]["hasNextPage"].as_bool() == Some(true);

    let mut fetched_total = first_conn["nodes"].as_array().map_or(0, Vec::len);
    let mut desc_nodes: Vec<serde_json::Value> = extract_viewer_pull_nodes(&first_page)
        .into_iter()
        .filter(|node| node["id"].as_str().is_some_and(|id| seen.insert(id.to_string())))
        .collect();
    spawn_detail_batches(details, detail_query, live_query, &desc_nodes).await;

    let mut asc_tail: Vec<serde_json::Value> = Vec::new();
    let mut page_seen: std::collections::HashSet<String> = desc_nodes
        .iter()
        .filter_map(|node| node["id"].as_str().map(str::to_string))
        .collect();

    if has_next {
        if let Some(text) = asc_task.await.ok().and_then(Result::ok) {
            if let Ok(asc_page) = serde_json::from_str::<serde_json::Value>(&text) {
                let raw_asc = asc_page["data"]["viewer"]["pullRequests"]["nodes"].as_array().cloned().unwrap_or_default();
                let mut added_unique = 0usize;
                for node in &raw_asc {
                    if let Some(id) = node["id"].as_str() {
                        if page_seen.insert(id.to_string()) {
                            added_unique += 1;
                        }
                    }
                }
                fetched_total += added_unique;
                let extra: Vec<serde_json::Value> = extract_viewer_pull_nodes(&asc_page)
                    .into_iter()
                    .rev()
                    .filter(|node| node["id"].as_str().is_some_and(|id| seen.insert(id.to_string())))
                    .collect();
                spawn_detail_batches(details, detail_query, live_query, &extra).await;
                asc_tail = extra;
            }
        }
    } else {
        asc_task.abort();
    }

    while has_next && cursor.is_some() && (total_count == 0 || fetched_total < total_count) {
        let page: serde_json::Value = serde_json::from_str(&graphql(&query, serde_json::json!({ "cursor": cursor, "dir": "DESC" })).await?)
            .map_err(|error| format!("invalid viewer pulls response: {error}"))?;
        let conn = &page["data"]["viewer"]["pullRequests"];
        let raw_nodes = conn["nodes"].as_array().cloned().unwrap_or_default();
        let mut added_unique = 0usize;
        for node in &raw_nodes {
            if let Some(id) = node["id"].as_str() {
                if page_seen.insert(id.to_string()) {
                    added_unique += 1;
                }
            }
        }
        if added_unique == 0 {
            break;
        }
        fetched_total += added_unique;
        let fresh: Vec<serde_json::Value> = extract_viewer_pull_nodes(&page)
            .into_iter()
            .filter(|node| node["id"].as_str().is_some_and(|id| seen.insert(id.to_string())))
            .collect();
        spawn_detail_batches(details, detail_query, live_query, &fresh).await;
        desc_nodes.extend(fresh);
        cursor = conn["pageInfo"]["endCursor"].as_str().map(str::to_string);
        has_next = conn["pageInfo"]["hasNextPage"].as_bool() == Some(true);
    }

    desc_nodes.extend(asc_tail);
    Ok(desc_nodes)
}

#[tauri::command]
async fn queue(kind: QueueKind) -> Result<String, String> {
    let search = format!(
        "query($q: String!, $cursor: String) {{ search(query: $q, type: ISSUE, first: {QUEUE_PAGE_SIZE}, after: $cursor) {{ issueCount pageInfo {{ hasNextPage endCursor }} nodes {{ {QUEUE_SEARCH_FIELDS} }} }} }}"
    );
    let detail = format!("query($ids: [ID!]!) {{ nodes(ids: $ids) {{ {QUEUE_DETAIL_FIELDS} }} }}");
    let live = format!("query($ids: [ID!]!) {{ nodes(ids: $ids) {{ {QUEUE_LIVE_FIELDS} }} }}");
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut desc_nodes: Vec<serde_json::Value> = Vec::new();
    let mut asc_tail: Vec<serde_json::Value> = Vec::new();
    let mut details: tokio::task::JoinSet<(bool, Result<String, String>)> = tokio::task::JoinSet::new();

    if matches!(kind, QueueKind::Mine) {
        desc_nodes = fetch_viewer_open_pulls(&mut details, &detail, &live, &mut seen).await?;
    } else {
        // For Involved, also collect `viewer.pullRequests` in parallel so Enterprise `internal` repos omitted by `search` still appear.
        let viewer_task = matches!(kind, QueueKind::Involved).then(|| {
            let query = format!(
                "query($cursor: String) {{ viewer {{ pullRequests(states: OPEN, first: {QUEUE_PAGE_SIZE}, after: $cursor, orderBy: {{ field: UPDATED_AT, direction: DESC }}) {{ pageInfo {{ hasNextPage endCursor }} nodes {{ {QUEUE_VIEWER_FIELDS} }} }} }} }}"
            );
            tokio::spawn(async move {
                let mut all: Vec<serde_json::Value> = Vec::new();
                let mut cursor: Option<String> = None;
                loop {
                    let raw = graphql(&query, serde_json::json!({ "cursor": cursor })).await?;
                    let page: serde_json::Value = serde_json::from_str(&raw).map_err(|error| error.to_string())?;
                    let conn = &page["data"]["viewer"]["pullRequests"];
                    all.extend(extract_viewer_pull_nodes(&page));
                    cursor = conn["pageInfo"]["endCursor"].as_str().map(str::to_string);
                    if conn["pageInfo"]["hasNextPage"].as_bool() != Some(true) || cursor.is_none() {
                        break;
                    }
                }
                Ok::<Vec<serde_json::Value>, String>(all)
            })
        });

        // Fire newest-first and oldest-first page 1 in parallel: covers <=200 PRs in 1 search round-trip.
        let asc_task = {
            let query = search.clone();
            let q = search_query_asc(kind);
            tokio::spawn(async move { graphql(&query, serde_json::json!({ "q": q, "cursor": serde_json::Value::Null })).await })
        };
        let desc_raw = graphql(&search, serde_json::json!({ "q": search_query(kind), "cursor": serde_json::Value::Null })).await?;
        let first_page: serde_json::Value = serde_json::from_str(&desc_raw).map_err(|error| format!("invalid search response: {error}"))?;
        let first_search = &first_page["data"]["search"];
        let issue_count = first_search["issueCount"].as_u64().unwrap_or(0) as usize;
        let mut cursor = first_search["pageInfo"]["endCursor"].as_str().map(str::to_string);
        let mut has_next = first_search["pageInfo"]["hasNextPage"].as_bool() == Some(true);

        let first_nodes: Vec<serde_json::Value> = extract_search_nodes(&first_page)
            .into_iter()
            .filter(|node| node["id"].as_str().is_some_and(|id| seen.insert(id.to_string())))
            .collect();
        spawn_detail_batches(&mut details, &detail, &live, &first_nodes).await;
        desc_nodes.extend(first_nodes);

        if has_next {
            if let Some(text) = asc_task.await.ok().and_then(Result::ok) {
                if let Ok(asc_page) = serde_json::from_str::<serde_json::Value>(&text) {
                    // Reverse asc-only nodes so the merged list stays ordered updated-desc.
                    let extra: Vec<serde_json::Value> = extract_search_nodes(&asc_page)
                        .into_iter()
                        .rev()
                        .filter(|node| node["id"].as_str().is_some_and(|id| seen.insert(id.to_string())))
                        .collect();
                    spawn_detail_batches(&mut details, &detail, &live, &extra).await;
                    asc_tail = extra;
                }
            }
        } else {
            asc_task.abort();
        }

        // Only paginate the middle gap when more than 200 PRs exist (or if the asc fetch failed).
        while has_next && cursor.is_some() && (issue_count == 0 || seen.len() < issue_count) {
            let page: serde_json::Value = serde_json::from_str(&graphql(&search, serde_json::json!({ "q": search_query(kind), "cursor": cursor })).await?)
                .map_err(|error| format!("invalid search response: {error}"))?;
            let result = &page["data"]["search"];
            let fresh: Vec<serde_json::Value> = extract_search_nodes(&page)
                .into_iter()
                .filter(|node| node["id"].as_str().is_some_and(|id| seen.insert(id.to_string())))
                .collect();
            if fresh.is_empty() {
                break;
            }
            spawn_detail_batches(&mut details, &detail, &live, &fresh).await;
            desc_nodes.extend(fresh);
            cursor = result["pageInfo"]["endCursor"].as_str().map(str::to_string);
            has_next = result["pageInfo"]["hasNextPage"].as_bool() == Some(true);
        }

        desc_nodes.extend(asc_tail);

        if let Some(task) = viewer_task {
            if let Ok(Ok(viewer_nodes)) = task.await {
                let extra: Vec<serde_json::Value> = viewer_nodes
                    .into_iter()
                    .filter(|node| node["id"].as_str().is_some_and(|id| seen.insert(id.to_string())))
                    .collect();
                if !extra.is_empty() {
                    spawn_detail_batches(&mut details, &detail, &live, &extra).await;
                    desc_nodes.extend(extra);
                    desc_nodes.sort_by(|left, right| {
                        right["updatedAt"]
                            .as_str()
                            .unwrap_or("")
                            .cmp(left["updatedAt"].as_str().unwrap_or(""))
                    });
                }
            }
        }
    }

    let search_meta: std::collections::HashMap<String, (String, String, String)> = desc_nodes
        .iter()
        .filter_map(|node| {
            Some((
                node["id"].as_str()?.to_string(),
                (
                    node["updatedAt"].as_str().unwrap_or("").to_string(),
                    node["headRefOid"].as_str().unwrap_or("").to_string(),
                    node["baseRefName"].as_str().unwrap_or("").to_string(),
                ),
            ))
        })
        .collect();

    let mut by_id: std::collections::HashMap<String, serde_json::Map<String, serde_json::Value>> = std::collections::HashMap::new();
    let mut fresh_static: Vec<(String, serde_json::Map<String, serde_json::Value>, bool)> = Vec::new();
    let mut failures = 0;
    while let Some(joined) = details.join_next().await {
        let Ok((is_full, Ok(text))) = joined else {
            failures += 1;
            continue;
        };
        let mut parsed: serde_json::Value = serde_json::from_str(&text).unwrap_or_default();
        for node in parsed["data"]["nodes"].as_array_mut().into_iter().flatten() {
            normalize_review_decision(node);
            let Some(obj) = node.as_object() else { continue };
            let Some(id) = obj.get("id").and_then(serde_json::Value::as_str) else { continue };
            if is_full {
                let mut static_fields = serde_json::Map::new();
                for key in STATIC_DETAIL_KEYS {
                    if let Some(value) = obj.get(key) {
                        static_fields.insert(key.to_string(), value.clone());
                    }
                }
                let has_stack = obj.get("stack").is_some_and(|value| !value.is_null());
                fresh_static.push((id.to_string(), static_fields, has_stack));
            }
            by_id.entry(id.to_string()).or_default().extend(obj.clone());
        }
    }
    if failures > 0 {
        eprintln!("[github] queue: {failures} detail batch(es) failed after retries; those rows show without checks or size");
    }

    // Store newly fetched static detail fields and fill in cached static fields for live-only rows.
    let cached_snapshot: std::collections::HashMap<String, serde_json::Map<String, serde_json::Value>> = {
        let mut guard = QUEUE_DETAIL_CACHE.lock().await;
        let cache = guard.get_or_insert_with(std::collections::HashMap::new);
        for (id, fields, has_stack) in fresh_static {
            if let Some((updated_at, head_ref_oid, base_ref_name)) = search_meta.get(&id) {
                cache.insert(
                    id,
                    CachedPullDetail {
                        updated_at: updated_at.clone(),
                        head_ref_oid: head_ref_oid.clone(),
                        base_ref_name: base_ref_name.clone(),
                        has_stack,
                        fields,
                    },
                );
            }
        }
        if cache.len() > QUEUE_DETAIL_CACHE_LIMIT {
            cache.retain(|id, _| search_meta.contains_key(id));
        }
        desc_nodes
            .iter()
            .filter_map(|node| {
                let id = node["id"].as_str()?;
                Some((id.to_string(), cache.get(id)?.fields.clone()))
            })
            .collect()
    };

    let merged: Vec<serde_json::Value> = desc_nodes
        .into_iter()
        .map(|mut node| {
            let id = node["id"].as_str().map(str::to_string);
            if let (Some(target), Some(id)) = (node.as_object_mut(), id) {
                if let Some(static_fields) = cached_snapshot.get(&id) {
                    for (key, value) in static_fields {
                        target.insert(key.clone(), value.clone());
                    }
                }
                if let Some(extra) = by_id.get(&id) {
                    for (key, value) in extra {
                        target.insert(key.clone(), value.clone());
                    }
                }
            }
            node
        })
        .collect();
    Ok(serde_json::json!([{ "data": { "search": { "nodes": merged } } }]).to_string())
}

fn is_node_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|character| character.is_ascii_alphanumeric() || matches!(character, '_' | '-' | '='))
}

#[tauri::command]
async fn merge_states(ids: Vec<String>) -> Result<String, String> {
    if ids.is_empty() || ids.len() > MAX_MERGE_STATE_IDS || !ids.iter().all(|id| is_node_id(id)) {
        return Err("invalid pull request ids".to_string());
    }
    // Check contexts moved to `failing_checks` (only non-SUCCESS PRs), so this batch stays light and skips `isRequired`.
    let query = "query($ids: [ID!]!) { nodes(ids: $ids) { ... on PullRequest { id mergeable mergeStateStatus reviewThreads(first: 100) { nodes { isResolved } } } } }";
    graphql(query, serde_json::json!({ "ids": ids })).await
}

/// Lightweight retry query for PRs whose mergeability was still UNKNOWN on the first pass.
#[tauri::command]
async fn merge_status_poll(ids: Vec<String>) -> Result<String, String> {
    if ids.is_empty() || ids.len() > MAX_MERGE_STATE_IDS || !ids.iter().all(|id| is_node_id(id)) {
        return Err("invalid pull request ids".to_string());
    }
    let query = "query($ids: [ID!]!) { nodes(ids: $ids) { ... on PullRequest { id mergeable mergeStateStatus } } }";
    graphql(query, serde_json::json!({ "ids": ids })).await
}

#[derive(Deserialize, Clone)]
pub struct CheckTarget {
    pub id: String,
    pub repo: String,
    pub base: String,
}

type RulesCacheEntry = (std::time::Instant, Option<std::collections::HashSet<String>>);
static RULES_CACHE: tokio::sync::Mutex<Option<std::collections::HashMap<(String, String), RulesCacheEntry>>> = tokio::sync::Mutex::const_new(None);

fn encode_branch_path(branch: &str) -> String {
    let mut encoded = String::with_capacity(branch.len());
    for byte in branch.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'/' => encoded.push(byte as char),
            _ => encoded.push_str(&format!("%{byte:02X}")),
        }
    }
    encoded
}

fn parse_required_check_rules(text: &str) -> Option<std::collections::HashSet<String>> {
    let rules: serde_json::Value = serde_json::from_str(text).ok()?;
    let mut names = std::collections::HashSet::new();
    for rule in rules.as_array()? {
        if rule["type"].as_str() != Some("required_status_checks") {
            continue;
        }
        for check in rule["parameters"]["required_status_checks"].as_array().into_iter().flatten() {
            if let Some(context) = check["context"].as_str() {
                if !context.is_empty() {
                    names.insert(context.to_string());
                }
            }
        }
    }
    (!names.is_empty()).then_some(names)
}

async fn required_checks_for_branch(repo: &str, base: &str) -> Option<std::collections::HashSet<String>> {
    let key = (repo.to_string(), base.to_string());
    {
        let cache = RULES_CACHE.lock().await;
        if let Some((fetched_at, entry)) = cache.as_ref().and_then(|map| map.get(&key)) {
            if fetched_at.elapsed().as_secs() < RULES_CACHE_TTL_SECS {
                return entry.clone();
            }
        }
    }
    let path = format!("repos/{repo}/rules/branches/{}", encode_branch_path(base));
    let parsed = github(Method::Get, &path, None, None).await.ok().and_then(|text| parse_required_check_rules(&text));
    let mut cache = RULES_CACHE.lock().await;
    cache
        .get_or_insert_with(std::collections::HashMap::new)
        .insert(key, (std::time::Instant::now(), parsed.clone()));
    parsed
}

struct LatestCheck {
    failed: bool,
    required: bool,
    timestamp: String,
}

fn is_failed_conclusion(value: &str) -> bool {
    matches!(value, "FAILURE" | "ERROR" | "TIMED_OUT" | "CANCELLED" | "ACTION_REQUIRED" | "STARTUP_FAILURE")
}

fn fold_check_nodes(
    latest: &mut std::collections::HashMap<String, LatestCheck>,
    nodes: &[serde_json::Value],
    static_required: Option<&std::collections::HashSet<String>>,
) {
    for node in nodes {
        let Some(kind) = node["__typename"].as_str() else { continue };
        let (name, timestamp, failed, required) = match kind {
            "CheckRun" => {
                let Some(name) = node["name"].as_str() else { continue };
                let timestamp = node["completedAt"]
                    .as_str()
                    .or_else(|| node["startedAt"].as_str())
                    .unwrap_or("")
                    .to_string();
                let completed = node["status"].as_str().map(|status| status.eq_ignore_ascii_case("COMPLETED")).unwrap_or(true);
                let failed = completed && node["conclusion"].as_str().is_some_and(is_failed_conclusion);
                let required = static_required.map_or_else(|| node["isRequired"].as_bool() == Some(true), |set| set.contains(name));
                (name.to_string(), timestamp, failed, required)
            }
            "StatusContext" => {
                let Some(name) = node["context"].as_str() else { continue };
                let timestamp = node["createdAt"].as_str().unwrap_or("").to_string();
                let failed = node["state"].as_str().is_some_and(is_failed_conclusion);
                let required = static_required.map_or_else(|| node["isRequired"].as_bool() == Some(true), |set| set.contains(name));
                (name.to_string(), timestamp, failed, required)
            }
            _ => continue,
        };
        match latest.get_mut(&name) {
            Some(prev) if timestamp < prev.timestamp => {
                prev.required |= required;
            }
            Some(prev) => {
                prev.failed = failed;
                prev.required |= required;
                prev.timestamp = timestamp;
            }
            None => {
                latest.insert(name, LatestCheck { failed, required, timestamp });
            }
        }
    }
}

fn summarize_checks(latest: &std::collections::HashMap<String, LatestCheck>) -> (Vec<String>, usize) {
    let mut failing_required: Vec<String> = Vec::new();
    let mut failing_optional = 0;
    for (name, check) in latest {
        if !check.failed {
            continue;
        }
        if check.required {
            failing_required.push(name.clone());
        } else {
            failing_optional += 1;
        }
    }
    failing_required.sort();
    (failing_required, failing_optional)
}

async fn fetch_pr_checks_pages(
    id: String,
    static_required: Option<std::collections::HashSet<String>>,
    mut latest: std::collections::HashMap<String, LatestCheck>,
    mut cursor: Option<String>,
) -> Result<(String, Vec<String>, usize), String> {
    let req_field = if static_required.is_some() { String::new() } else { format!(" isRequired(pullRequestId: \"{id}\")") };
    let query = format!(
        "query($id: ID!, $cursor: String) {{ node(id: $id) {{ ... on PullRequest {{ commits(last: 1) {{ nodes {{ commit {{ statusCheckRollup {{ contexts(first: 100, after: $cursor) {{ pageInfo {{ hasNextPage endCursor }} nodes {{ __typename ... on CheckRun {{ name status conclusion completedAt startedAt{req_field} }} ... on StatusContext {{ context state createdAt{req_field} }} }} }} }} }} }} }} }} }} }}"
    );
    loop {
        let text = graphql(&query, serde_json::json!({ "id": id, "cursor": cursor })).await?;
        let parsed: serde_json::Value = serde_json::from_str(&text).map_err(|error| error.to_string())?;
        let contexts = &parsed["data"]["node"]["commits"]["nodes"][0]["commit"]["statusCheckRollup"]["contexts"];
        if let Some(nodes) = contexts["nodes"].as_array() {
            fold_check_nodes(&mut latest, nodes, static_required.as_ref());
        }
        let has_next = contexts["pageInfo"]["hasNextPage"].as_bool() == Some(true);
        cursor = contexts["pageInfo"]["endCursor"].as_str().map(str::to_string);
        if !has_next || cursor.is_none() {
            break;
        }
    }
    let (failing_required, failing_optional) = summarize_checks(&latest);
    Ok((id, failing_required, failing_optional))
}

const STATIC_CHECK_BATCH: usize = 8;

/// Paginated, rerun-deduped failing checks for non-SUCCESS PRs. Uses cached branch rulesets to batch static PRs
/// via `nodes(ids)` without `isRequired`, and falls back to `isRequired(pullRequestId)` when no ruleset applies.
#[tauri::command]
async fn failing_checks(pulls: Vec<CheckTarget>) -> Result<String, String> {
    if pulls.is_empty() {
        return Ok(serde_json::json!({ "data": [] }).to_string());
    }
    if pulls.len() > MAX_CHECK_TARGETS {
        return Err("too many check targets".to_string());
    }
    for target in &pulls {
        if !is_node_id(&target.id) || validate_repo(&target.repo).is_err() || !is_safe_branch(&target.base) {
            return Err("invalid check target".to_string());
        }
    }
    let unique_branches: std::collections::HashSet<(String, String)> = pulls.iter().map(|t| (t.repo.clone(), t.base.clone())).collect();
    let mut rules_jobs = tokio::task::JoinSet::new();
    for (repo, base) in unique_branches {
        rules_jobs.spawn(async move {
            let set = required_checks_for_branch(&repo, &base).await;
            ((repo, base), set)
        });
    }
    let mut rules_map: std::collections::HashMap<(String, String), Option<std::collections::HashSet<String>>> = std::collections::HashMap::new();
    while let Some(Ok((key, set))) = rules_jobs.join_next().await {
        rules_map.insert(key, set);
    }

    let mut static_targets: Vec<(String, std::collections::HashSet<String>)> = Vec::new();
    let mut dynamic_ids: Vec<String> = Vec::new();
    for target in pulls {
        match rules_map.get(&(target.repo, target.base)).cloned().flatten() {
            Some(req_set) => static_targets.push((target.id, req_set)),
            None => dynamic_ids.push(target.id),
        }
    }

    let mut rows: Vec<serde_json::Value> = Vec::new();
    let mut follow_up = tokio::task::JoinSet::new();

    for id in dynamic_ids {
        follow_up.spawn(fetch_pr_checks_pages(id, None, std::collections::HashMap::new(), None));
    }

    // First page of all static-ruleset PRs in compact `nodes(ids)` batches (no `isRequired` resolver).
    let batch_query = "query($ids: [ID!]!) { nodes(ids: $ids) { ... on PullRequest { id commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) { pageInfo { hasNextPage endCursor } nodes { __typename ... on CheckRun { name status conclusion completedAt startedAt } ... on StatusContext { context state createdAt } } } } } } } } } }";
    let mut batch_jobs = tokio::task::JoinSet::new();
    for chunk in static_targets.chunks(STATIC_CHECK_BATCH) {
        let ids: Vec<String> = chunk.iter().map(|(id, _)| id.clone()).collect();
        let req_by_id: std::collections::HashMap<String, std::collections::HashSet<String>> = chunk.iter().cloned().collect();
        batch_jobs.spawn(async move {
            let text = graphql(batch_query, serde_json::json!({ "ids": ids })).await?;
            Ok::<_, String>((text, req_by_id))
        });
    }

    while let Some(joined) = batch_jobs.join_next().await {
        let Ok(Ok((text, req_by_id))) = joined else { continue };
        let parsed: serde_json::Value = serde_json::from_str(&text).unwrap_or_default();
        for node in parsed["data"]["nodes"].as_array().into_iter().flatten() {
            let Some(id) = node["id"].as_str() else { continue };
            let Some(req_set) = req_by_id.get(id) else { continue };
            let mut latest = std::collections::HashMap::new();
            let contexts = &node["commits"]["nodes"][0]["commit"]["statusCheckRollup"]["contexts"];
            if let Some(nodes) = contexts["nodes"].as_array() {
                fold_check_nodes(&mut latest, nodes, Some(req_set));
            }
            let has_next = contexts["pageInfo"]["hasNextPage"].as_bool() == Some(true);
            let cursor = contexts["pageInfo"]["endCursor"].as_str().map(str::to_string);
            if has_next && cursor.is_some() {
                follow_up.spawn(fetch_pr_checks_pages(id.to_string(), Some(req_set.clone()), latest, cursor));
            } else {
                let (failing_required, failing_optional) = summarize_checks(&latest);
                rows.push(serde_json::json!({
                    "id": id,
                    "failingRequired": failing_required,
                    "failingOptional": failing_optional,
                }));
            }
        }
    }

    while let Some(joined) = follow_up.join_next().await {
        if let Ok(Ok((id, failing_required, failing_optional))) = joined {
            rows.push(serde_json::json!({
                "id": id,
                "failingRequired": failing_required,
                "failingOptional": failing_optional,
            }));
        }
    }
    Ok(serde_json::json!({ "data": rows }).to_string())
}

fn is_safe_branch(branch: &str) -> bool {
    !branch.is_empty() && branch.len() <= 255 && !branch.chars().any(|character| character.is_control())
}

#[tauri::command]
async fn pull(repo: String, number: u64) -> Result<String, String> {
    validate_repo(&repo)?;
    let (owner, name) = repo.split_once('/').ok_or("invalid repository")?;
    let query = format!("query($owner: String!, $name: String!, $number: Int!) {{ repository(owner: $owner, name: $name) {{ pullRequest(number: $number) {{ state {QUEUE_FIELDS} stack {{ baseRefName entries(first: 100) {{ nodes {{ position pullRequest {{ state {QUEUE_FIELDS} }} }} }} }} }} }} }}");
    let raw = graphql(&query, serde_json::json!({ "owner": owner, "name": name, "number": number })).await?;
    let mut parsed: serde_json::Value = serde_json::from_str(&raw).map_err(|error| error.to_string())?;
    let pr = &mut parsed["data"]["repository"]["pullRequest"];
    normalize_review_decision(pr);
    if let Some(entries) = pr["stack"]["entries"]["nodes"].as_array_mut() {
        for entry in entries {
            normalize_review_decision(&mut entry["pullRequest"]);
        }
    }
    Ok(parsed.to_string())
}

/// Open pulls stacked directly on `head` (above) and the open pull whose head is `base` (below).
#[tauri::command]
async fn stack_neighbors(repo: String, head: String, base: String) -> Result<String, String> {
    validate_repo(&repo)?;
    if !is_safe_branch(&head) || !is_safe_branch(&base) {
        return Err("invalid branch".to_string());
    }
    let (owner, name) = repo.split_once('/').ok_or("invalid repository")?;
    let query = format!("query($owner: String!, $name: String!, $head: String!, $base: String!) {{ repository(owner: $owner, name: $name) {{ above: pullRequests(baseRefName: $head, states: OPEN, first: 20) {{ nodes {{ {QUEUE_FIELDS} }} }} below: pullRequests(headRefName: $base, states: OPEN, first: 5) {{ nodes {{ {QUEUE_FIELDS} }} }} }} }}");
    let raw = graphql(&query, serde_json::json!({ "owner": owner, "name": name, "head": head, "base": base })).await?;
    let mut parsed: serde_json::Value = serde_json::from_str(&raw).map_err(|error| error.to_string())?;
    for key in ["above", "below"] {
        if let Some(nodes) = parsed["data"]["repository"][key]["nodes"].as_array_mut() {
            for node in nodes {
                normalize_review_decision(node);
            }
        }
    }
    Ok(parsed.to_string())
}

#[tauri::command]
async fn threads(repo: String, number: u64) -> Result<String, String> {
    validate_repo(&repo)?;
    let (owner, name) = repo.split_once('/').ok_or("invalid repository")?;
    let query = "query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { reviewThreads(first: 100) { nodes { id isResolved isOutdated path line originalLine diffSide viewerCanResolve comments(first: 30) { totalCount nodes { id bodyHTML createdAt url author { login avatarUrl __typename } } } } } } } }";
    graphql(query, serde_json::json!({ "owner": owner, "name": name, "number": number })).await
}

/// Takes a pull out of its merge queue. GitHub has no REST endpoint for this, only the GraphQL mutation.
#[tauri::command]
async fn dequeue(pull_id: String) -> Result<String, String> {
    if !is_node_id(&pull_id) {
        return Err("invalid pull request id".to_string());
    }
    let query = "mutation($id: ID!) { dequeuePullRequest(input: { id: $id }) { mergeQueueEntry { id } } }";
    let output = graphql(query, serde_json::json!({ "id": pull_id })).await?;
    let parsed: serde_json::Value = serde_json::from_str(&output).map_err(|error| error.to_string())?;
    if let Some(message) = parsed["errors"][0]["message"].as_str() {
        return Err(message.to_string());
    }
    Ok("dequeued".to_string())
}

#[tauri::command]
async fn set_thread_resolved(thread_id: String, resolved: bool) -> Result<String, String> {
    if !is_node_id(&thread_id) {
        return Err("invalid thread id".to_string());
    }
    let mutation = if resolved { "resolveReviewThread" } else { "unresolveReviewThread" };
    let query = format!("mutation($id: ID!) {{ {mutation}(input: {{ threadId: $id }}) {{ thread {{ id isResolved }} }} }}");
    graphql_mutation(&query, serde_json::json!({ "id": thread_id })).await
}

#[tauri::command]
async fn reply_to_thread(thread_id: String, body: String) -> Result<String, String> {
    if !is_node_id(&thread_id) {
        return Err("invalid thread id".to_string());
    }
    if body.trim().is_empty() || body.len() > MAX_COMMENT_BYTES {
        return Err("reply must be between 1 and 65000 bytes".to_string());
    }
    let query = "mutation($id: ID!, $body: String!) { addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $id, body: $body }) { comment { id } } }";
    graphql_mutation(query, serde_json::json!({ "id": thread_id, "body": body })).await
}

/// Strips markdown/HTML boilerplate from a PR body into a compact plain-text summary for local and Jev search.
fn extract_body_excerpt(body: &str, max_chars: usize) -> String {
    let mut out = String::with_capacity(max_chars.min(body.len()));
    let mut in_fence = false;
    let mut in_comment = false;
    let mut last_space = true;
    for raw_line in body.lines() {
        let trimmed = raw_line.trim();
        if trimmed.starts_with("```") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence || trimmed.is_empty() || trimmed.starts_with("| ---") || trimmed.starts_with("|---") {
            continue;
        }
        let mut line = trimmed.to_string();
        loop {
            if in_comment {
                if let Some(end) = line.find("-->") {
                    line = line[end + 3..].to_string();
                    in_comment = false;
                } else {
                    line.clear();
                    break;
                }
            } else if let Some(start) = line.find("<!--") {
                if let Some(end) = line[start + 4..].find("-->") {
                    line.replace_range(start..start + 4 + end + 3, " ");
                } else {
                    line.truncate(start);
                    in_comment = true;
                    break;
                }
            } else {
                break;
            }
        }
        // Strip HTML tags and markdown link/image URLs while keeping readable link text.
        let mut plain = String::with_capacity(line.len());
        let bytes = line.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i] == b'<' {
                if let Some(close) = line[i..].find('>') {
                    i += close + 1;
                    plain.push(' ');
                    continue;
                }
            }
            if bytes[i] == b'!' && i + 1 < bytes.len() && bytes[i + 1] == b'[' {
                if let Some(mid) = line[i + 2..].find("](") {
                    if let Some(end) = line[i + 2 + mid + 2..].find(')') {
                        i = i + 2 + mid + 2 + end + 1;
                        plain.push(' ');
                        continue;
                    }
                }
            }
            if bytes[i] == b'[' {
                if let Some(mid) = line[i + 1..].find("](") {
                    if let Some(end) = line[i + 1 + mid + 2..].find(')') {
                        plain.push_str(&line[i + 1..i + 1 + mid]);
                        i = i + 1 + mid + 2 + end + 1;
                        continue;
                    }
                }
            }
            let ch = line[i..].chars().next().unwrap();
            plain.push(ch);
            i += ch.len_utf8();
        }
        for word in plain.split_whitespace() {
            if word.starts_with("http://") || word.starts_with("https://") {
                continue;
            }
            let cleaned = word.trim_matches(|ch: char| matches!(ch, '#' | '*' | '`' | '>' | '|' | '_' | '~'));
            if cleaned.is_empty() || cleaned == "-" {
                continue;
            }
            if !last_space {
                out.push(' ');
            }
            out.push_str(cleaned);
            last_space = false;
            if out.chars().count() >= max_chars {
                return out.chars().take(max_chars).collect();
            }
        }
    }
    out
}

/// Fetches compact plain-text body excerpts and touched file paths in parallel batches for instant local and Jev filtering.
#[tauri::command]
async fn pull_excerpts(ids: Vec<String>) -> Result<String, String> {
    if ids.is_empty() || ids.len() > MAX_EXCERPT_IDS || !ids.iter().all(|id| is_node_id(id)) {
        return Err("invalid pull request ids".to_string());
    }
    let query = "query($ids: [ID!]!) { nodes(ids: $ids) { ... on PullRequest { id body files(first: 25) { nodes { path } } } } }";
    let raw = graphql(query, serde_json::json!({ "ids": ids })).await?;
    let parsed: serde_json::Value = serde_json::from_str(&raw).map_err(|error| error.to_string())?;
    let rows: Vec<serde_json::Value> = parsed["data"]["nodes"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|node| {
            let id = node["id"].as_str()?;
            let excerpt = extract_body_excerpt(node["body"].as_str().unwrap_or(""), BODY_EXCERPT_CHARS);
            let file_paths: Vec<&str> = node["files"]["nodes"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|file| file["path"].as_str())
                .collect();
            Some(serde_json::json!({ "id": id, "bodyExcerpt": excerpt, "filePaths": file_paths }))
        })
        .collect();
    Ok(serde_json::json!({ "data": rows }).to_string())
}

/// Fetches description, conversation and review threads in a single GraphQL round-trip when opening or prefetching a PR.
#[tauri::command]
async fn pull_details(repo: String, number: u64) -> Result<String, String> {
    validate_repo(&repo)?;
    let (owner, name) = repo.split_once('/').ok_or("invalid repository")?;
    let query = "query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { bodyHTML comments(last: 50) { totalCount nodes { id bodyHTML createdAt url author { login avatarUrl __typename } } } reviews(last: 30) { totalCount nodes { id state bodyHTML submittedAt url author { login avatarUrl __typename } comments { totalCount } } } reviewThreads(first: 100) { nodes { id isResolved isOutdated path line originalLine diffSide viewerCanResolve comments(first: 30) { totalCount nodes { id bodyHTML createdAt url author { login avatarUrl __typename } } } } } } } }";
    graphql(query, serde_json::json!({ "owner": owner, "name": name, "number": number })).await
}

#[tauri::command]
async fn conversation(repo: String, number: u64) -> Result<String, String> {
    validate_repo(&repo)?;
    let (owner, name) = repo.split_once('/').ok_or("invalid repository")?;
    let query = "query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { comments(last: 50) { totalCount nodes { id bodyHTML createdAt url author { login avatarUrl __typename } } } reviews(last: 30) { totalCount nodes { id state bodyHTML submittedAt url author { login avatarUrl __typename } comments { totalCount } } } } } }";
    graphql(query, serde_json::json!({ "owner": owner, "name": name, "number": number })).await
}

#[tauri::command]
async fn body(repo: String, number: u64) -> Result<String, String> {
    validate_repo(&repo)?;
    let (owner, name) = repo.split_once('/').ok_or("invalid repository")?;
    let query = "query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { bodyHTML } } }";
    let output = graphql(query, serde_json::json!({ "owner": owner, "name": name, "number": number })).await?;
    let parsed: serde_json::Value = serde_json::from_str(&output).map_err(|error| error.to_string())?;
    Ok(parsed["data"]["repository"]["pullRequest"]["bodyHTML"].as_str().unwrap_or("").to_string())
}

static IMAGE_CACHE: tokio::sync::Mutex<Option<std::collections::HashMap<String, (String, std::time::Instant)>>> = tokio::sync::Mutex::const_new(None);

/// Parses `github.com/{owner}/{repo}/(blob|raw)/{rest}` or `raw.githubusercontent.com/{owner}/{repo}/{rest}` into (owner, repo, rest segments).
/// Strictly rejects non-GitHub hosts so the user's GitHub token is never sent anywhere else.
fn parse_github_file_url(raw: &str) -> Option<(String, String, Vec<String>)> {
    let without_query = raw.split(['?', '#']).next()?;
    let rest = if let Some(after) = without_query.strip_prefix("https://github.com/") {
        let mut parts = after.split('/');
        let owner = parts.next()?;
        let repo = parts.next()?;
        let kind = parts.next()?;
        if !matches!(kind, "blob" | "raw") {
            return None;
        }
        let tail: Vec<String> = parts.filter(|part| !part.is_empty()).map(str::to_string).collect();
        (owner, repo, tail)
    } else {
        let after = without_query.strip_prefix("https://raw.githubusercontent.com/")?;
        let mut parts = after.split('/');
        let owner = parts.next()?;
        let repo = parts.next()?;
        let tail: Vec<String> = parts.filter(|part| !part.is_empty()).map(str::to_string).collect();
        (owner, repo, tail)
    };
    if !is_safe_segment(rest.0) || !is_safe_segment(rest.1) || rest.2.len() < 2 {
        return None;
    }
    // Strip optional `refs/heads/` prefix used by some raw URLs.
    let tail = if rest.2.len() >= 4 && rest.2[0] == "refs" && rest.2[1] == "heads" {
        rest.2[2..].to_vec()
    } else {
        rest.2
    };
    Some((rest.0.to_string(), rest.1.to_string(), tail))
}

fn image_mime_for_path(path: &str, header_ct: Option<&str>) -> Option<&'static str> {
    if let Some(ct) = header_ct {
        let base = ct.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
        match base.as_str() {
            "image/webp" => return Some("image/webp"),
            "image/png" => return Some("image/png"),
            "image/jpeg" | "image/jpg" => return Some("image/jpeg"),
            "image/gif" => return Some("image/gif"),
            "image/avif" => return Some("image/avif"),
            "image/svg+xml" => return Some("image/svg+xml"),
            _ => {}
        }
    }
    let lower = path.to_ascii_lowercase();
    if lower.ends_with(".webp") { Some("image/webp") }
    else if lower.ends_with(".png") { Some("image/png") }
    else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") { Some("image/jpeg") }
    else if lower.ends_with(".gif") { Some("image/gif") }
    else if lower.ends_with(".avif") { Some("image/avif") }
    else if lower.ends_with(".svg") { Some("image/svg+xml") }
    else { None }
}

fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 { TABLE[((n >> 6) & 63) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[(n & 63) as usize] as char } else { '=' });
    }
    out
}

/// Fetches a private/internal GitHub repo image via the authenticated Contents API so `<img>` tags in PR bodies render without browser cookies.
#[tauri::command]
async fn github_image(url: String) -> Result<String, String> {
    let (owner, repo, segments) = parse_github_file_url(&url).ok_or("unsupported image URL")?;
    let cache_key = format!("{owner}/{repo}/{}", segments.join("/"));
    {
        let mut guard = IMAGE_CACHE.lock().await;
        if let Some((data_url, last_used)) = guard.as_mut().and_then(|cache| cache.get_mut(&cache_key)) {
            *last_used = std::time::Instant::now();
            return Ok(data_url.clone());
        }
    }
    let token = github_token().await?;
    let max_ref_parts = (segments.len() - 1).min(3);
    let mut last_error = "image not found".to_string();
    // Try 1-segment ref first (e.g. `pr-media`), then 2- and 3-segment refs for branches containing slashes.
    for ref_parts in 1..=max_ref_parts {
        let git_ref = segments[..ref_parts].join("/");
        let file_path = segments[ref_parts..].join("/");
        let encoded_ref = encode_branch_path(&git_ref);
        let api_url = format!("{}/repos/{owner}/{repo}/contents/{file_path}?ref={encoded_ref}", github_api_base());
        let response = {
            let _slot = GH_SLOTS.acquire().await.map_err(|error| error.to_string())?;
            github_client()
                .get(&api_url)
                .bearer_auth(&token)
                .header("X-GitHub-Api-Version", "2022-11-28")
                .header("Accept", "application/vnd.github.raw")
                .send()
                .await
        };
        let response = match response {
            Ok(res) => res,
            Err(error) => {
                reset_github_client();
                return Err(error.without_url().to_string());
            }
        };
        let status = response.status();
        if status.as_u16() == 404 {
            last_error = format!("HTTP 404 for {owner}/{repo}@{git_ref}:{file_path}");
            continue;
        }
        if !status.is_success() {
            return Err(format!("GitHub image fetch failed ({status})"));
        }
        let header_ct = response.headers().get("content-type").and_then(|value| value.to_str().ok()).map(str::to_string);
        let mime = image_mime_for_path(&file_path, header_ct.as_deref()).ok_or("not an image")?;
        let bytes = response.bytes().await.map_err(|error| error.without_url().to_string())?;
        if bytes.len() > IMAGE_MAX_BYTES {
            return Err("image too large".to_string());
        }
        let data_url = format!("data:{mime};base64,{}", encode_base64(&bytes));
        if bytes.len() <= IMAGE_CACHE_MAX_ENTRY_BYTES {
            let mut guard = IMAGE_CACHE.lock().await;
            let cache = guard.get_or_insert_with(std::collections::HashMap::new);
            if cache.len() >= IMAGE_CACHE_LIMIT && !cache.contains_key(&cache_key) {
                if let Some(oldest) = cache.iter().min_by_key(|(_, (_, ts))| *ts).map(|(k, _)| k.clone()) {
                    cache.remove(&oldest);
                }
            }
            cache.insert(cache_key, (data_url.clone(), std::time::Instant::now()));
        }
        return Ok(data_url);
    }
    Err(last_error)
}

#[tauri::command]
async fn diff(repo: String, number: u64) -> Result<String, String> {
    validate_repo(&repo)?;
    let path = format!("repos/{repo}/pulls/{number}");
    match github(Method::Get, &path, None, Some("application/vnd.github.v3.diff")).await {
        Ok(patch) => Ok(patch),
        Err(error) if error.contains("too_large") || error.contains("406") || error.contains("exceeded") => {
            diff_from_files(&repo, number).await
        }
        Err(error) => Err(error),
    }
}

async fn diff_from_files(repo: &str, number: u64) -> Result<String, String> {
    let first = github_response(Method::Get, &format!("repos/{repo}/pulls/{number}/files?per_page=100&page=1"), None, None).await?;
    let mut files: Vec<PullFile> = serde_json::from_str(&first.body).map_err(|error| error.to_string())?;
    // GitHub lists at most 3000 files (30 pages of 100). When `Link: rel="last"` is present, fetch pages 2..=last in parallel.
    if files.len() == 100 {
        if let Some(last) = first.link.as_deref().and_then(parse_last_page).map(|page| page.min(30)) {
            let mut jobs = tokio::task::JoinSet::new();
            for page in 2..=last {
                let path = format!("repos/{repo}/pulls/{number}/files?per_page=100&page={page}");
                jobs.spawn(async move {
                    let raw = github(Method::Get, &path, None, None).await?;
                    let batch: Vec<PullFile> = serde_json::from_str(&raw).map_err(|error| error.to_string())?;
                    Ok::<(usize, Vec<PullFile>), String>((page, batch))
                });
            }
            let mut rest: Vec<(usize, Vec<PullFile>)> = Vec::with_capacity(last.saturating_sub(1));
            while let Some(joined) = jobs.join_next().await {
                let (page, batch) = joined.map_err(|error| error.to_string())??;
                rest.push((page, batch));
            }
            rest.sort_by_key(|(page, _)| *page);
            for (_, batch) in rest {
                files.extend(batch);
            }
        } else {
            for page in 2..=30 {
                let raw = github(Method::Get, &format!("repos/{repo}/pulls/{number}/files?per_page=100&page={page}"), None, None).await?;
                let batch: Vec<PullFile> = serde_json::from_str(&raw).map_err(|error| error.to_string())?;
                let is_last = batch.len() < 100;
                files.extend(batch);
                if is_last {
                    break;
                }
            }
        }
    }
    let patch = files
        .into_iter()
        .take(MAX_DIFF_FALLBACK_FILES)
        .map(|file| file_patch(&file))
        .collect::<Vec<_>>()
        .join("");
    Ok(patch)
}

fn file_patch(file: &PullFile) -> String {
    let old_name = file.previous_filename.as_deref().unwrap_or(&file.filename);
    let (old_path, new_path) = match file.status.as_str() {
        "added" => ("/dev/null".to_string(), format!("b/{}", file.filename)),
        "removed" => (format!("a/{old_name}"), "/dev/null".to_string()),
        _ => (format!("a/{old_name}"), format!("b/{}", file.filename)),
    };
    let body = file.patch.as_deref().unwrap_or("");
    let rename = if file.status == "renamed" {
        format!("rename from {old_name}\nrename to {}\n", file.filename)
    } else {
        String::new()
    };
    let hunks = if body.is_empty() { String::new() } else { format!("--- {old_path}\n+++ {new_path}\n{body}\n") };
    format!("diff --git a/{old_name} b/{}\n{rename}{hunks}", file.filename)
}

#[tauri::command]
async fn approve(repo: String, number: u64) -> Result<String, String> {
    validate_repo(&repo)?;
    github(Method::Post, &format!("repos/{repo}/pulls/{number}/reviews"), Some(serde_json::json!({ "event": "APPROVE" })), None).await.map(|_| "approved".to_string())
}

const MAX_COMMENT_BYTES: usize = 65_000;

#[tauri::command]
async fn close(repo: String, number: u64, comment: Option<String>) -> Result<String, String> {
    validate_repo(&repo)?;
    let comment = comment.filter(|body| !body.trim().is_empty());
    if comment.as_ref().is_some_and(|body| body.len() > MAX_COMMENT_BYTES) {
        return Err("comment must be at most 65000 bytes".to_string());
    }
    // Same order as `gh pr close --comment`: the comment first, so it lands on the PR even if closing then fails.
    if let Some(body) = comment {
        github(Method::Post, &format!("repos/{repo}/issues/{number}/comments"), Some(serde_json::json!({ "body": body })), None).await?;
    }
    github(Method::Patch, &format!("repos/{repo}/pulls/{number}"), Some(serde_json::json!({ "state": "closed" })), None).await.map(|_| "closed".to_string())
}

#[tauri::command]
async fn comment(repo: String, number: u64, body: String) -> Result<String, String> {
    validate_repo(&repo)?;
    if body.trim().is_empty() || body.len() > MAX_COMMENT_BYTES {
        return Err("comment must be between 1 and 65000 bytes".to_string());
    }
    let path = format!("repos/{repo}/issues/{number}/comments");
    let output = github(Method::Post, &path, Some(serde_json::json!({ "body": body })), None).await?;
    let parsed: serde_json::Value = serde_json::from_str(&output).map_err(|error| error.to_string())?;
    Ok(parsed["html_url"].as_str().unwrap_or("").to_string())
}

fn devin_binary() -> String {
    let home = std::env::var("HOME").unwrap_or_default();
    [format!("{home}/.local/bin/devin"), "/opt/homebrew/bin/devin".to_string(), "/usr/local/bin/devin".to_string()]
        .into_iter()
        .find(|candidate| Path::new(candidate).exists())
        .unwrap_or_else(|| "devin".to_string())
}

const DEVIN_LOAD_TIMEOUT_SECS: u64 = 60;
const DEVIN_DELIVERY_TIMEOUT_SECS: u64 = 30;

#[derive(Clone, Debug, PartialEq, Eq)]
struct DevinCredentials {
    api_key: String,
    api_url: String,
}

static DEVIN_ORG: tokio::sync::Mutex<Option<(String, String, String)>> = tokio::sync::Mutex::const_new(None);

fn parse_toml_string(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let inner = trimmed.strip_prefix('"')?.strip_suffix('"')?;
    Some(inner.replace("\\\"", "\"").replace("\\\\", "\\"))
}

fn parse_devin_credentials(contents: &str) -> Option<DevinCredentials> {
    let mut api_key = None;
    let mut api_url = None;
    for line in contents.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') || trimmed.starts_with('[') {
            continue;
        }
        let Some((key, value)) = trimmed.split_once('=') else { continue };
        match key.trim() {
            "windsurf_api_key" => api_key = parse_toml_string(value).filter(|text| !text.is_empty()),
            "devin_api_url" => api_url = parse_toml_string(value).filter(|text| text.starts_with("https://")),
            _ => {}
        }
    }
    Some(DevinCredentials {
        api_key: api_key?,
        api_url: api_url.unwrap_or_else(|| "https://api.devin.ai".to_string()).trim_end_matches('/').to_string(),
    })
}

fn read_devin_credentials() -> Option<DevinCredentials> {
    let mut candidates = Vec::new();
    if let Ok(xdg) = std::env::var("XDG_DATA_HOME") {
        if !xdg.is_empty() {
            candidates.push(std::path::PathBuf::from(xdg).join("devin/credentials.toml"));
        }
    }
    if let Ok(home) = std::env::var("HOME") {
        if !home.is_empty() {
            candidates.push(std::path::PathBuf::from(&home).join(".local/share/devin/credentials.toml"));
            candidates.push(std::path::PathBuf::from(&home).join("Library/Application Support/devin/credentials.toml"));
        }
    }
    candidates
        .into_iter()
        .find_map(|path| std::fs::read_to_string(path).ok().and_then(|text| parse_devin_credentials(&text)))
}

fn extract_devin_org_id(body: &serde_json::Value) -> Option<String> {
    let org = body
        .get("devin_sessions_org_id")
        .and_then(serde_json::Value::as_str)
        .or_else(|| body.get("org_id").and_then(serde_json::Value::as_str))?;
    let is_safe = !org.is_empty() && org.len() <= 128 && org.chars().all(|character| character.is_ascii_alphanumeric() || matches!(character, '_' | '-'));
    is_safe.then(|| org.to_string())
}

async fn resolve_devin_org_id(credentials: &DevinCredentials) -> Result<String, String> {
    let mut cached = DEVIN_ORG.lock().await;
    if let Some((cached_url, cached_key, org_id)) = cached.as_ref() {
        if cached_url == &credentials.api_url && cached_key == &credentials.api_key {
            return Ok(org_id.clone());
        }
    }
    let response = http_client()
        .get(format!("{}/v3/self", credentials.api_url))
        .bearer_auth(&credentials.api_key)
        .send()
        .await
        .map_err(|error| format!("Devin API error: {}", error.without_url()))?;
    let status = response.status();
    let text = response.text().await.map_err(|error| error.without_url().to_string())?;
    if status.as_u16() == 401 || status.as_u16() == 403 {
        *cached = None;
        return Err("Devin sign-in failed; run `devin auth login`".to_string());
    }
    if !status.is_success() {
        return Err(format!("Devin /v3/self returned {status}"));
    }
    let parsed: serde_json::Value = serde_json::from_str(&text).map_err(|error| format!("invalid Devin /v3/self response: {error}"))?;
    let org_id = extract_devin_org_id(&parsed).ok_or("Devin /v3/self did not return an org_id")?;
    *cached = Some((credentials.api_url.clone(), credentials.api_key.clone(), org_id.clone()));
    Ok(org_id)
}

/// Posts directly to Devin's v3 REST API (~200 ms) instead of replaying the full session transcript over `devin acp --cloud` (20-60 s).
async fn message_devin_http(credentials: &DevinCredentials, session_id: &str, message: &str) -> Result<String, String> {
    let org_id = resolve_devin_org_id(credentials).await?;
    let url = format!("{}/v3/organizations/{org_id}/sessions/{}/messages", credentials.api_url, session_id.to_ascii_lowercase());
    let payload = serde_json::json!({ "message": message }).to_string();
    let response = http_client()
        .post(&url)
        .bearer_auth(&credentials.api_key)
        .header("Content-Type", "application/json")
        .body(payload)
        .send()
        .await
        .map_err(|error| format!("Devin API error: {}", error.without_url()))?;
    let status = response.status();
    let text = response.text().await.map_err(|error| error.without_url().to_string())?;
    if status.is_success() {
        return Ok("delivered".to_string());
    }
    if status.as_u16() == 401 || status.as_u16() == 403 {
        *DEVIN_ORG.lock().await = None;
        return Err("Devin sign-in failed; run `devin auth login`".to_string());
    }
    let detail = serde_json::from_str::<serde_json::Value>(&text)
        .ok()
        .and_then(|value| value.get("detail").and_then(serde_json::Value::as_str).map(str::to_string))
        .unwrap_or_else(|| text.chars().take(200).collect());
    Err(format!("Devin rejected the message ({status}): {detail}"))
}

async fn acp_send(stdin: &mut tokio::process::ChildStdin, id: u64, method: &str, params: serde_json::Value) -> Result<(), String> {
    use tokio::io::AsyncWriteExt;
    let line = serde_json::json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }).to_string() + "\n";
    stdin.write_all(line.as_bytes()).await.map_err(|error| format!("devin acp write failed: {error}"))?;
    stdin.flush().await.map_err(|error| format!("devin acp write failed: {error}"))
}

async fn acp_await_delivery(lines: &mut tokio::io::Lines<tokio::io::BufReader<tokio::process::ChildStdout>>, prompt_id: u64, text: &str) -> Result<(), String> {
    let needle: String = text.chars().take(80).collect();
    while let Some(line) = lines.next_line().await.map_err(|error| error.to_string())? {
        let Ok(message) = serde_json::from_str::<serde_json::Value>(&line) else { continue };
        if message.get("id").and_then(serde_json::Value::as_u64) == Some(prompt_id) {
            if let Some(error) = message.get("error") {
                return Err(error.get("message").and_then(serde_json::Value::as_str).unwrap_or("unknown error").to_string());
            }
            return Ok(());
        }
        let update = &message["params"]["update"];
        let is_echo = update["sessionUpdate"] == "user_message_chunk" && update["content"]["text"].as_str().is_some_and(|echoed| echoed.contains(needle.as_str()));
        if is_echo {
            return Ok(());
        }
    }
    Err("devin acp closed before confirming delivery".to_string())
}

async fn acp_await_response(lines: &mut tokio::io::Lines<tokio::io::BufReader<tokio::process::ChildStdout>>, id: u64) -> Result<serde_json::Value, String> {
    while let Some(line) = lines.next_line().await.map_err(|error| error.to_string())? {
        let Ok(message) = serde_json::from_str::<serde_json::Value>(&line) else { continue };
        if message.get("id").and_then(serde_json::Value::as_u64) != Some(id) {
            continue;
        }
        if let Some(error) = message.get("error") {
            let text = error.get("message").and_then(serde_json::Value::as_str).unwrap_or("unknown error");
            return Err(text.to_string());
        }
        return Ok(message.get("result").cloned().unwrap_or(serde_json::Value::Null));
    }
    Err("devin acp closed the connection".to_string())
}

async fn message_devin_acp(session_id: &str, message: &str) -> Result<String, String> {
    let workdir = std::env::temp_dir().join("pr-review-devin");
    std::fs::create_dir_all(&workdir).map_err(|error| error.to_string())?;
    let workdir_text = workdir.to_string_lossy().to_string();
    let mut child = Command::new(devin_binary())
        .args(["acp", "--cloud"])
        .current_dir(&workdir)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|error| format!("could not run devin: {error}"))?;
    let mut stdin = child.stdin.take().ok_or("devin acp has no stdin")?;
    let stdout = child.stdout.take().ok_or("devin acp has no stdout")?;
    let mut lines = tokio::io::AsyncBufReadExt::lines(tokio::io::BufReader::new(stdout));
    let acp_session = format!("devin-{}", session_id.to_ascii_lowercase());
    let handshake = async {
        acp_send(&mut stdin, 1, "initialize", serde_json::json!({ "protocolVersion": 1, "clientCapabilities": { "fs": { "readTextFile": false, "writeTextFile": false }, "terminal": false }, "clientInfo": { "name": "pr-review", "version": env!("CARGO_PKG_VERSION") } })).await?;
        acp_await_response(&mut lines, 1).await.map_err(|error| format!("Devin sign-in failed ({error}); run `devin auth login`"))?;
        acp_send(&mut stdin, 2, "session/load", serde_json::json!({ "sessionId": acp_session, "cwd": workdir_text, "mcpServers": [] })).await?;
        acp_await_response(&mut lines, 2).await.map_err(|error| format!("Devin couldn't open session {session_id}: {error}"))?;
        acp_send(&mut stdin, 3, "session/prompt", serde_json::json!({ "sessionId": acp_session, "prompt": [{ "type": "text", "text": message }] })).await
    };
    tokio::time::timeout(std::time::Duration::from_secs(DEVIN_LOAD_TIMEOUT_SECS), handshake)
        .await
        .map_err(|_| format!("timed out after {DEVIN_LOAD_TIMEOUT_SECS}s reaching Devin"))??;
    let delivery = tokio::time::timeout(std::time::Duration::from_secs(DEVIN_DELIVERY_TIMEOUT_SECS), acp_await_delivery(&mut lines, 3, message.trim())).await;
    drop(stdin);
    let _ = child.kill().await;
    match delivery {
        Ok(Ok(())) => Ok("delivered".to_string()),
        Ok(Err(error)) => Err(format!("Devin rejected the message: {error}")),
        Err(_) => Err(format!("sent, but Devin didn't confirm within {DEVIN_DELIVERY_TIMEOUT_SECS}s; check the session")),
    }
}

#[tauri::command]
async fn message_devin(session_id: String, message: String) -> Result<String, String> {
    let is_valid_session = (16..=64).contains(&session_id.len()) && session_id.chars().all(|character| character.is_ascii_hexdigit());
    if !is_valid_session {
        return Err("invalid Devin session id".to_string());
    }
    if message.trim().is_empty() || message.len() > MAX_COMMENT_BYTES {
        return Err("message must be between 1 and 65000 bytes".to_string());
    }
    let credentials = tauri::async_runtime::spawn_blocking(read_devin_credentials).await.ok().flatten();
    if let Some(credentials) = credentials {
        return message_devin_http(&credentials, &session_id, &message).await;
    }
    message_devin_acp(&session_id, &message).await
}

#[tauri::command]
async fn viewer() -> Result<String, String> {
    let output = github(Method::Get, "user", None, None).await?;
    let parsed: serde_json::Value = serde_json::from_str(&output).map_err(|error| error.to_string())?;
    Ok(parsed["login"].as_str().unwrap_or("").to_string())
}

#[tauri::command]
async fn merge_queue(repo: String, base: String) -> Result<String, String> {
    validate_repo(&repo)?;
    if base.is_empty() || base.len() > 255 || base.starts_with('-') || base.chars().any(|character| character.is_whitespace() || character.is_control()) {
        return Err("invalid base branch".to_string());
    }
    let (owner, name) = repo.split_once('/').ok_or("invalid repository")?;
    let query = "query($owner: String!, $name: String!, $branch: String!) { repository(owner: $owner, name: $name) { mergeQueue(branch: $branch) { url configuration { mergeMethod } } } }";
    graphql(query, serde_json::json!({ "owner": owner, "name": name, "branch": base })).await
}

#[tauri::command]
async fn merge(repo: String, number: u64, method: MergeMethod, queued: bool, stacked: Option<bool>) -> Result<String, String> {
    validate_repo(&repo)?;
    let method_name = match method {
        MergeMethod::Squash => "squash",
        MergeMethod::Merge => "merge",
        MergeMethod::Rebase => "rebase",
    };
    let is_stacked = stacked.unwrap_or(false);
    // Direct non-stacked merges use synchronous `PUT /pulls/{n}/merge` so conflicts and branch-protection rejections fail immediately instead of returning a misleading `202 pending`.
    if !queued && !is_stacked {
        let path = format!("repos/{repo}/pulls/{number}/merge");
        let payload = serde_json::json!({ "merge_method": method_name });
        for attempt in 0..2 {
            match github(Method::Put, &path, Some(payload.clone()), None).await {
                Ok(output) => {
                    let parsed: serde_json::Value = serde_json::from_str(&output).map_err(|error| error.to_string())?;
                    if parsed["merged"].as_bool() == Some(true) {
                        return Ok("merged".to_string());
                    }
                    return Err(parsed["message"].as_str().unwrap_or("Merge was not completed").to_string());
                }
                Err(error) if attempt == 0 && error.to_ascii_lowercase().contains("base branch was modified") => {
                    tokio::time::sleep(std::time::Duration::from_millis(700)).await;
                }
                Err(error) => return Err(error),
            }
        }
        return Err("Merge failed after base branch update".to_string());
    }
    // `merge-async` is required for merge queues and for stacked pulls (landing every open pull below this one into the stack's base).
    let path = format!("repos/{repo}/pulls/{number}/merge-async");
    let payload = if queued { serde_json::json!({ "merge_action": "merge_queue" }) } else { serde_json::json!({ "merge_action": "default", "merge_method": method_name }) };
    let output = github(Method::Put, &path, Some(payload), None).await?;
    let parsed: serde_json::Value = serde_json::from_str(&output).map_err(|error| error.to_string())?;
    let status = match parsed["status"].as_str() {
        Some("failed") => return Err(parsed["details"]["message"].as_str().unwrap_or("Merge failed").to_string()),
        Some(status) => status.to_string(),
        None => return Err("Unexpected merge response".to_string()),
    };
    // For direct stacked merges that accept asynchronously, poll the PR briefly so conflicts surface immediately instead of falsely reporting "Merged".
    if !queued && status == "pending" {
        let pr_path = format!("repos/{repo}/pulls/{number}");
        for delay_ms in [500_u64, 900, 1200, 1500, 1800, 2000] {
            tokio::time::sleep(std::time::Duration::from_millis(delay_ms)).await;
            if let Ok(pr_json) = github(Method::Get, &pr_path, None, None).await {
                if let Ok(pr) = serde_json::from_str::<serde_json::Value>(&pr_json) {
                    if pr["merged"].as_bool() == Some(true) {
                        return Ok("merged".to_string());
                    }
                    if pr["mergeable"].as_bool() == Some(false) || pr["mergeable_state"].as_str() == Some("dirty") {
                        return Err("Pull request has merge conflicts with its base branch".to_string());
                    }
                }
            }
        }
    }
    Ok(status)
}

fn resolve_openrouter_key() -> Option<String> {
    if let Ok(key) = std::env::var("OPENROUTER_API_KEY") {
        if !key.trim().is_empty() {
            return Some(key.trim().to_string());
        }
    }
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string());
    let output = std::process::Command::new(shell)
        .args(["-l", "-i", "-c", "printf %s \"$OPENROUTER_API_KEY\""])
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .output()
        .ok()?;
    let key = String::from_utf8(output.stdout).ok()?.trim().to_string();
    (key.starts_with("sk-") && !key.contains(char::is_whitespace)).then_some(key)
}

fn openrouter_key() -> Option<&'static str> {
    OPENROUTER_KEY.get_or_init(resolve_openrouter_key).as_deref()
}

#[tauri::command]
async fn review_context(repo: String, number: u64) -> Result<String, String> {
    validate_repo(&repo)?;
    let (owner, name) = repo.split_once('/').ok_or("invalid repository")?;
    let query = "query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { body files(first: 100) { totalCount nodes { path additions deletions } } reviews(last: 20) { nodes { state bodyText submittedAt author { login __typename } } } comments(last: 25) { nodes { bodyText createdAt author { login __typename } } } reviewThreads(last: 100) { nodes { isResolved isOutdated } } } } }";
    graphql(query, serde_json::json!({ "owner": owner, "name": name, "number": number })).await
}

#[tauri::command]
async fn readiness_available() -> bool {
    tauri::async_runtime::spawn_blocking(|| openrouter_key().is_some()).await.unwrap_or(false)
}

#[tauri::command]
async fn readiness(request: String) -> Result<String, String> {
    if request.len() > MAX_READINESS_STATE_BYTES {
        return Err("decisions request too large".to_string());
    }
    let key = tauri::async_runtime::spawn_blocking(openrouter_key)
        .await
        .map_err(|error| error.to_string())?
        .ok_or("OPENROUTER_API_KEY not configured")?;
    let response = http_client()
        .post(DECISIONS_URL)
        .bearer_auth(key)
        .header("Content-Type", "application/json")
        .header("X-Title", "PR Review")
        .body(request)
        .send()
        .await
        .map_err(|error| error.without_url().to_string())?;
    let status = response.status();
    let text = response.text().await.map_err(|error| error.without_url().to_string())?;
    if status.is_success() {
        return Ok(text);
    }
    Err(format!("Decisions {status}: {}", text.chars().take(300).collect::<String>()))
}

/// Calls OpenRouter's `/api/alpha/extractions` (Cloudflare Clairic) for typed field/list extraction with 0 output tokens.
#[tauri::command]
async fn extractions(request: String) -> Result<String, String> {
    if request.len() > MAX_READINESS_STATE_BYTES {
        return Err("extractions request too large".to_string());
    }
    let key = tauri::async_runtime::spawn_blocking(openrouter_key)
        .await
        .map_err(|error| error.to_string())?
        .ok_or("OPENROUTER_API_KEY not configured")?;
    let response = http_client()
        .post(EXTRACTIONS_URL)
        .bearer_auth(key)
        .header("Content-Type", "application/json")
        .header("X-Title", "PR Review")
        .body(request)
        .send()
        .await
        .map_err(|error| error.without_url().to_string())?;
    let status = response.status();
    let text = response.text().await.map_err(|error| error.without_url().to_string())?;
    if status.is_success() {
        return Ok(text);
    }
    Err(format!("Extractions {status}: {}", text.chars().take(300).collect::<String>()))
}

/// Asks an OpenRouter chat model for a file grouping. The frontend builds the full request body (model, messages,
/// structured-output schema); this only checks its size and adds the key, which never leaves the backend.
#[tauri::command]
async fn group_files(request: String) -> Result<String, String> {
    if request.len() > MAX_GROUPING_REQUEST_BYTES {
        return Err("grouping request too large".to_string());
    }
    let key = tauri::async_runtime::spawn_blocking(openrouter_key)
        .await
        .map_err(|error| error.to_string())?
        .ok_or("OPENROUTER_API_KEY not configured")?;
    let response = grouping_client()
        .post(CHAT_URL)
        .bearer_auth(key)
        .header("Content-Type", "application/json")
        .header("X-Title", "PR Review")
        .body(request)
        .send()
        .await
        .map_err(|error| error.without_url().to_string())?;
    let status = response.status();
    let text = response.text().await.map_err(|error| error.without_url().to_string())?;
    if status.is_success() {
        return Ok(text);
    }
    Err(format!("OpenRouter {status}: {}", text.chars().take(300).collect::<String>()))
}

/// Grouping reads a whole diff, so it gets a longer timeout than the 30 s readiness client.
fn grouping_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .connect_timeout(std::time::Duration::from_secs(10))
            .timeout(std::time::Duration::from_secs(90))
            .tcp_keepalive(std::time::Duration::from_secs(20))
            .build()
            .expect("http client")
    })
}

fn http_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .connect_timeout(std::time::Duration::from_secs(10))
            .timeout(std::time::Duration::from_secs(30))
            .tcp_keepalive(std::time::Duration::from_secs(20))
            .build()
            .expect("http client")
    })
}

/// Decodes AppleScript's `«data HTML3C6120...»` hex payload into UTF-8 HTML for rich-text clipboard links.
fn decode_applescript_html_hex(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let hex = trimmed.strip_prefix("«data HTML")?.strip_suffix('»')?;
    if hex.len() < 2 || hex.len() % 2 != 0 {
        return None;
    }
    let mut bytes = Vec::with_capacity(hex.len() / 2);
    for pair in hex.as_bytes().chunks_exact(2) {
        let pair_str = std::str::from_utf8(pair).ok()?;
        bytes.push(u8::from_str_radix(pair_str, 16).ok()?);
    }
    String::from_utf8(bytes).ok()
}

fn looks_like_pr_text(text: &str) -> bool {
    text.contains("/pull/") || text.as_bytes().windows(2).any(|w| w[0] == b'#' && w[1].is_ascii_digit())
}

/// Reads the system clipboard natively (macOS `pbpaste`, with rich-text HTML fallback when links have no plain-text URLs)
/// so `⌘V` and `⇧O` work reliably in WKWebView even when focus isn't inside an editable input.
#[tauri::command]
async fn read_clipboard() -> Result<String, String> {
    let plain = match Command::new("/usr/bin/pbpaste").output().await {
        Ok(out) if out.status.success() => String::from_utf8_lossy(&out.stdout).into_owned(),
        Ok(out) => return Err(format!("pbpaste exited {}", out.status)),
        Err(error) => return Err(error.to_string()),
    };
    if looks_like_pr_text(&plain) || !plain.trim().is_empty() && !plain.contains('\n') {
        return Ok(plain);
    }
    // If multi-line plain text has no PR URLs/numbers (e.g. rich-text hyperlinks copied from Slack/Notion/chat),
    // inspect the HTML pasteboard so `<a href=".../pull/123">` links still paste cleanly.
    if let Ok(out) = Command::new("/usr/bin/osascript")
        .args(["-e", "try", "-e", "the clipboard as «class HTML»", "-e", "end try"])
        .output()
        .await
    {
        if out.status.success() {
            let raw = String::from_utf8_lossy(&out.stdout);
            if let Some(html) = decode_applescript_html_hex(&raw) {
                if html.contains("/pull/") {
                    return Ok(html);
                }
            }
        }
    }
    Ok(plain)
}

#[tauri::command]
async fn open_in_browser(url: String) -> Result<(), String> {
    let is_safe = url.starts_with("https://")
        && url.len() <= 4_096
        && !url.chars().any(|character| character.is_whitespace() || character.is_control());
    if !is_safe {
        return Err("only https links can be opened".to_string());
    }
    // The default browser, so link routers like Ferry or Velja can pick the browser and profile.
    let status = Command::new("/usr/bin/open").args(["--", &url]).status().await.map_err(|error| error.to_string())?;
    if status.success() { Ok(()) } else { Err(format!("could not open {url}")) }
}

/// Direct Rust entry points for the offline `net_bench` binary; calls the exact same command functions the app invokes.
pub mod bench_api {
    pub use super::{CheckTarget, QueueKind};

    pub async fn queue(kind: QueueKind) -> Result<String, String> {
        super::queue(kind).await
    }

    pub async fn pull_details(repo: String, number: u64) -> Result<String, String> {
        super::pull_details(repo, number).await
    }

    pub async fn diff(repo: String, number: u64) -> Result<String, String> {
        super::diff(repo, number).await
    }

    pub async fn merge_states(ids: Vec<String>) -> Result<String, String> {
        super::merge_states(ids).await
    }

    pub async fn failing_checks(pulls: Vec<CheckTarget>) -> Result<String, String> {
        super::failing_checks(pulls).await
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .menu(|app| {
            use tauri::menu::{MenuBuilder, MenuItem, PredefinedMenuItem, SubmenuBuilder};
            let app_menu = SubmenuBuilder::new(app, "PR Review")
                .about(None)
                .separator()
                .services()
                .separator()
                .hide()
                .hide_others()
                .show_all()
                .separator()
                .quit()
                .build()?;
            let paste_item = MenuItem::with_id(app, "paste", "Paste", true, Some("CmdOrCtrl+V"))?;
            let edit_menu = SubmenuBuilder::new(app, "Edit")
                .undo()
                .redo()
                .separator()
                .cut()
                .copy()
                .item(&paste_item)
                .item(&PredefinedMenuItem::select_all(app, None)?)
                .build()?;
            let window_menu = SubmenuBuilder::new(app, "Window")
                .minimize()
                .maximize()
                .separator()
                .close_window()
                .build()?;
            MenuBuilder::new(app).items(&[&app_menu, &edit_menu, &window_menu]).build()
        })
        .on_menu_event(|app, event| {
            if event.id().as_ref() == "paste" {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.eval("window.dispatchEvent(new CustomEvent('pr-review-paste'))");
                }
            }
        })
        .invoke_handler(tauri::generate_handler![queue, pull, pull_details, pull_excerpts, stack_neighbors, viewer, comment, message_devin, threads, dequeue, set_thread_resolved, reply_to_thread, merge_queue, merge_states, merge_status_poll, failing_checks, conversation, body, diff, github_image, approve, merge, close, open_in_browser, read_clipboard, review_context, readiness_available, readiness, extractions, group_files, reset_connections])
        .run(tauri::generate_context!())
        .expect("error while running PR Review");
}


#[cfg(test)]
mod tests {
    use super::{classify_graphql_error, decode_applescript_html_hex, encode_base64, etag_store, extract_body_excerpt, extract_devin_org_id, fold_check_nodes, github_error_detail, graphql_errors_only, image_mime_for_path, normalize_review_decision, parse_devin_credentials, parse_github_file_url, parse_last_page, parse_required_check_rules, partition_for_hydration, summarize_checks, CachedPullDetail, DevinCredentials, GithubError, LatestCheck};

    /// Talks to the real GitHub API with gh's token: `cargo test -- --ignored live_github --nocapture`.
    #[tokio::test]
    #[ignore]
    async fn live_github_queue_and_pull_loads() {
        use super::{diff, failing_checks, merge_states, pull_details, queue, viewer, CheckTarget, QueueKind};
        let started = std::time::Instant::now();
        let login = viewer().await.expect("viewer");
        println!("viewer {login} in {} ms", started.elapsed().as_millis());
        for kind in [QueueKind::Mine, QueueKind::Review, QueueKind::Involved] {
            let started = std::time::Instant::now();
            let raw = queue(kind).await.expect("queue");
            let pages: serde_json::Value = serde_json::from_str(&raw).unwrap();
            let nodes = pages[0]["data"]["search"]["nodes"].as_array().unwrap();
            let with_detail = nodes.iter().filter(|node| node["reviewDecision"] != serde_json::Value::Null || node["commits"].is_object()).count();
            let missing_checks = nodes.iter().filter(|node| !node["commits"].is_object()).count();
            println!("queue {:?}: {} PRs, {} with details, {} missing details, {} ms", kind as u8, nodes.len(), with_detail, missing_checks, started.elapsed().as_millis());
            println!("  queue payload {} KB", raw.len() / 1024);
            assert_eq!(missing_checks, 0, "every PR gets its detail fields");
            if matches!(kind, QueueKind::Mine) {
                let ms_started = std::time::Instant::now();
                let ids: Vec<String> = nodes.iter().filter_map(|node| node["id"].as_str().map(str::to_string)).collect();
                let targets: Vec<CheckTarget> = nodes
                    .iter()
                    .filter(|node| {
                        let st = node["commits"]["nodes"][0]["commit"]["statusCheckRollup"]["state"].as_str();
                        st.is_some() && st != Some("SUCCESS")
                    })
                    .filter_map(|node| {
                        Some(CheckTarget {
                            id: node["id"].as_str()?.to_string(),
                            repo: node["repository"]["nameWithOwner"].as_str()?.to_string(),
                            base: node["stack"]["baseRefName"].as_str().or_else(|| node["baseRefName"].as_str())?.to_string(),
                        })
                    })
                    .collect();
                let target_count = targets.len();
                let mut jobs = tokio::task::JoinSet::new();
                for chunk in ids.chunks(12) {
                    let batch = chunk.to_vec();
                    jobs.spawn(async move { merge_states(batch).await });
                }
                for chunk in targets.chunks(25) {
                    let batch = chunk.to_vec();
                    jobs.spawn(async move { failing_checks(batch).await });
                }
                let mut ok_batches = 0;
                while let Some(joined) = jobs.join_next().await {
                    assert!(joined.unwrap().is_ok());
                    ok_batches += 1;
                }
                println!("  mine merge_states ({} PRs) + failing_checks ({target_count} non-SUCCESS PRs) in {} ms ({ok_batches} batches)", ids.len(), ms_started.elapsed().as_millis());
            }
            if let Some(first) = nodes.first() {
                let repo = first["repository"]["nameWithOwner"].as_str().unwrap().to_string();
                let number = first["number"].as_u64().unwrap();
                let started = std::time::Instant::now();
                let (pd, d) = tokio::join!(pull_details(repo.clone(), number), diff(repo.clone(), number));
                println!("  {repo}#{number}: pull_details {} B, diff {} B in {} ms (parallel)", pd.expect("pull_details").len(), d.expect("diff").len(), started.elapsed().as_millis());
            }
        }
        // Second refresh of Involved should hit QUEUE_DETAIL_CACHE and run much faster.
        let started = std::time::Instant::now();
        let raw = queue(QueueKind::Involved).await.expect("warm queue");
        let pages: serde_json::Value = serde_json::from_str(&raw).unwrap();
        let nodes = pages[0]["data"]["search"]["nodes"].as_array().unwrap();
        println!("warm queue Involved: {} PRs in {} ms", nodes.len(), started.elapsed().as_millis());
        assert!(nodes.iter().all(|node| node["commits"].is_object() && node["additions"].is_number()));
    }

    #[test]
    fn parses_link_last_page_and_partitions_cached_pulls() {
        let link = r#"<https://api.github.com/repositories/1/pulls/2/files?per_page=100&page=2>; rel="next", <https://api.github.com/repositories/1/pulls/2/files?per_page=100&page=7>; rel="last""#;
        assert_eq!(parse_last_page(link), Some(7));
        assert_eq!(parse_last_page(r#"<https://api.github.com/x?page=1>; rel="prev""#), None);

        let mut cache = std::collections::HashMap::new();
        cache.insert(
            "p1".to_string(),
            CachedPullDetail {
                updated_at: "2026-11-20T00:00:00Z".to_string(),
                head_ref_oid: "aaa".to_string(),
                base_ref_name: "main".to_string(),
                has_stack: false,
                fields: serde_json::Map::new(),
            },
        );
        cache.insert(
            "p2".to_string(),
            CachedPullDetail {
                updated_at: "2026-11-20T00:00:00Z".to_string(),
                head_ref_oid: "bbb".to_string(),
                base_ref_name: "main".to_string(),
                has_stack: true,
                fields: serde_json::Map::new(),
            },
        );
        let nodes = vec![
            serde_json::json!({"id": "p1", "updatedAt": "2026-11-20T00:00:00Z", "headRefOid": "aaa", "baseRefName": "main"}),
            serde_json::json!({"id": "p2", "updatedAt": "2026-11-20T00:00:00Z", "headRefOid": "bbb", "baseRefName": "main"}),
            serde_json::json!({"id": "p3", "updatedAt": "2026-11-20T00:00:00Z", "headRefOid": "ccc", "baseRefName": "main"}),
        ];
        let (full, live) = partition_for_hydration(&cache, &nodes);
        assert_eq!(live, vec!["p1".to_string()]);
        assert_eq!(full, vec!["p2".to_string(), "p3".to_string()]);

        let mut etags = std::collections::HashMap::new();
        etag_store(&mut etags, "k1".to_string(), "\"e1\"".to_string(), "ok".to_string(), None);
        assert_eq!(etags.get("k1").map(|entry| entry.etag.as_str()), Some("\"e1\""));

        let body = "<!-- hidden comment -->\n## Summary\nAdds [Stripe backoff](https://stripe.com/docs) for 429s.\n![shot](https://img.example/a.png)\n```ts\nconst x = 1;\n```\nSee https://example.com/run for logs.";
        let excerpt = extract_body_excerpt(body, 200);
        assert!(excerpt.contains("Summary Adds Stripe backoff for 429s."));
        assert!(!excerpt.contains("hidden comment"));
        assert!(!excerpt.contains("const x = 1"));
        assert!(!excerpt.contains("https://"));
    }

    #[tokio::test]
    async fn reset_connections_clears_caches_and_rebuilds_client() {
        {
            let mut guard = super::ETAG_CACHE.lock().await;
            let cache = guard.get_or_insert_with(std::collections::HashMap::new);
            etag_store(cache, "test-k".to_string(), "\"e1\"".to_string(), "body".to_string(), None);
        }
        assert!(super::reset_connections().await.is_ok());
        assert!(super::ETAG_CACHE.lock().await.as_ref().is_none_or(std::collections::HashMap::is_empty));
        let _client = super::github_client();
    }

    #[test]
    fn parses_private_github_image_urls_and_encodes_base64() {
        assert_eq!(
            parse_github_file_url("https://github.com/OpenRouterIncubator/ori/blob/pr-media/6332/s23-413-partial.webp?raw=true"),
            Some(("OpenRouterIncubator".into(), "ori".into(), vec!["pr-media".into(), "6332".into(), "s23-413-partial.webp".into()]))
        );
        assert_eq!(
            parse_github_file_url("https://raw.githubusercontent.com/o/r/refs/heads/main/img/shot.png"),
            Some(("o".into(), "r".into(), vec!["main".into(), "img".into(), "shot.png".into()]))
        );
        assert_eq!(parse_github_file_url("https://evil.example/o/r/blob/main/a.png"), None);
        assert_eq!(parse_github_file_url("https://github.com/o/r/issues/1"), None);
        assert_eq!(image_mime_for_path("6332/a.webp", Some("application/octet-stream")), Some("image/webp"));
        assert_eq!(image_mime_for_path("6332/file.bin", Some("text/plain")), None);
        assert_eq!(encode_base64(b"hello"), "aGVsbG8=");
        assert_eq!(encode_base64(b"hi"), "aGk=");
        assert_eq!(
            github_error_detail(r#"{"status":"pending","details":{"message":"A merge request already exists for this pull request.","uuid":"abc"}}"#),
            "A merge request already exists for this pull request."
        );
        assert_eq!(github_error_detail(r#"{"message":"Pull Request is not mergeable"}"#), "Pull Request is not mergeable");
    }

    #[test]
    fn normalizes_null_review_decision_from_latest_opinionated_reviews() {
        let mut approved = serde_json::json!({
            "reviewDecision": null,
            "latestOpinionatedReviews": { "nodes": [{ "state": "APPROVED" }] }
        });
        normalize_review_decision(&mut approved);
        assert_eq!(approved["reviewDecision"], "APPROVED");
        assert!(approved.get("latestOpinionatedReviews").is_none());

        let mut mixed = serde_json::json!({
            "reviewDecision": null,
            "latestOpinionatedReviews": { "nodes": [{ "state": "APPROVED" }, { "state": "CHANGES_REQUESTED" }] }
        });
        normalize_review_decision(&mut mixed);
        assert_eq!(mixed["reviewDecision"], "CHANGES_REQUESTED");

        let mut protected = serde_json::json!({
            "reviewDecision": "REVIEW_REQUIRED",
            "latestOpinionatedReviews": { "nodes": [{ "state": "APPROVED" }] }
        });
        normalize_review_decision(&mut protected);
        assert_eq!(protected["reviewDecision"], "REVIEW_REQUIRED");

        let mut none = serde_json::json!({
            "reviewDecision": null,
            "latestOpinionatedReviews": { "nodes": [] }
        });
        normalize_review_decision(&mut none);
        assert!(none["reviewDecision"].is_null());
        assert_eq!(decode_applescript_html_hex("«data HTML3C613E68693C2F613E»").as_deref(), Some("<a>hi</a>"));
        assert_eq!(decode_applescript_html_hex("not html"), None);
    }

    #[tokio::test]
    #[ignore]
    async fn live_github_private_image_fetch() {
        let url = "https://github.com/OpenRouterIncubator/ori/blob/pr-media/6332/s23-413-partial.webp?raw=true".to_string();
        let data_url = super::github_image(url).await.expect("github_image");
        println!("fetched data_url prefix={} len={}", &data_url[..32], data_url.len());
        assert!(data_url.starts_with("data:image/webp;base64,"));
        assert!(data_url.len() > 5_000);
    }

    #[test]
    fn parses_required_check_rules_from_branch_rulesets() {
        let raw = r#"[
            {"type":"pull_request","parameters":{}},
            {"type":"required_status_checks","parameters":{"required_status_checks":[{"context":"lint"},{"context":"unit"}]}}
        ]"#;
        let parsed = parse_required_check_rules(raw).expect("rules");
        assert!(parsed.contains("lint"));
        assert!(parsed.contains("unit"));
        assert_eq!(parsed.len(), 2);
        assert!(parse_required_check_rules("[]").is_none());
    }

    #[test]
    fn fold_checks_dedupes_reruns_by_latest_timestamp_and_splits_required() {
        let mut latest: std::collections::HashMap<String, LatestCheck> = std::collections::HashMap::new();
        let req = ["unit".to_string(), "typecheck".to_string()].into_iter().collect();
        let nodes = vec![
            serde_json::json!({"__typename":"CheckRun","name":"unit","status":"COMPLETED","conclusion":"FAILURE","completedAt":"2026-11-01T10:00:00Z"}),
            serde_json::json!({"__typename":"CheckRun","name":"unit","status":"COMPLETED","conclusion":"SUCCESS","completedAt":"2026-11-01T10:05:00Z"}),
            serde_json::json!({"__typename":"CheckRun","name":"typecheck","status":"COMPLETED","conclusion":"FAILURE","completedAt":"2026-11-01T10:02:00Z"}),
            serde_json::json!({"__typename":"CheckRun","name":"visual-regression","status":"COMPLETED","conclusion":"FAILURE","completedAt":"2026-11-01T10:02:00Z"}),
            serde_json::json!({"__typename":"CheckRun","name":"lint","status":"IN_PROGRESS","conclusion":null,"startedAt":"2026-11-01T10:06:00Z"}),
        ];
        fold_check_nodes(&mut latest, &nodes, Some(&req));
        let (failing_required, failing_optional) = summarize_checks(&latest);
        assert_eq!(failing_required, vec!["typecheck".to_string()]);
        assert_eq!(failing_optional, 1);
    }

    #[test]
    fn graphql_errors_fail_only_when_there_is_no_data() {
        assert_eq!(graphql_errors_only(r#"{"data":null,"errors":[{"message":"Something went wrong"}]}"#), Some("Something went wrong".to_string()));
        assert_eq!(graphql_errors_only(r#"{"data":{"nodes":[null]},"errors":[{"message":"Could not resolve to a node"}]}"#), None);
        assert_eq!(graphql_errors_only(r#"{"data":{"viewer":{"login":"a"}}}"#), None);
        assert!(matches!(classify_graphql_error("Something went wrong while executing your query".to_string()), GithubError::Retryable(_)));
        assert!(matches!(classify_graphql_error("Could not resolve to a Repository".to_string()), GithubError::Fatal(_)));
    }

    #[test]
    fn parses_devin_credentials_and_org_id() {
        let toml = "windsurf_api_key = \"sk-test-123\"\ndevin_api_url = \"https://api.devinenterprise.com/\"\n";
        assert_eq!(
            parse_devin_credentials(toml),
            Some(DevinCredentials {
                api_key: "sk-test-123".to_string(),
                api_url: "https://api.devinenterprise.com".to_string(),
            })
        );
        assert_eq!(
            parse_devin_credentials("windsurf_api_key = \"sk-only\"\n"),
            Some(DevinCredentials {
                api_key: "sk-only".to_string(),
                api_url: "https://api.devin.ai".to_string(),
            })
        );
        assert_eq!(parse_devin_credentials("devin_api_url = \"https://api.devin.ai\"\n"), None);
        assert_eq!(
            extract_devin_org_id(&serde_json::json!({ "org_id": "org_1", "devin_sessions_org_id": "clerk-org_2" })),
            Some("clerk-org_2".to_string())
        );
        assert_eq!(extract_devin_org_id(&serde_json::json!({ "org_id": "../bad" })), None);
    }
}
