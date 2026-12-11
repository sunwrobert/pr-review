# ExactReview Mobile Design

ExactReview mirrors the desktop PR Review app (`src/styles.css`, `src/themes.ts`, `src/main.ts`, `src/commands.ts`), adapted to a 390 px phone screen with one-thumb reachability. No separate redesign — the same palette, density, status grammar, diff styling, and bulk-action model carry over directly.

## Ported Design Tokens (`app.forma` ← `src/styles.css`)

| Desktop CSS token (`src/styles.css`) | Dark value | Light value (`src/themes.ts`) | Exact token (`app.forma`) | Usage |
|---|---|---|---|---|
| `--bg` | `#0f1011` | `#ffffff` | `bg` | Page background |
| `--bg-elev` | `#141516` | `#fafafa` | `bg.elev` | Bars, sheets, cards, search input |
| `--bg-hover` | `#1c1d1f` | `#f3f3f5` | `bg.hover` | File headers, chips, hover/pressed rows |
| `--bg-active` | `#232427` | `#ececef` | `bg.active` | Active tab, selected/checked row |
| `--border` | `#23252a` | `#e3e3e6` | `border` | Controls, sheets, bulk bar |
| `--border-soft` | `#1b1c1f` | `#eeeef0` | `border.soft` | Row dividers, section rules |
| `--text` | `#f7f8f8` | `#16171a` | `text.primary` | Titles, headings, primary labels |
| `--text-2` | `#d0d6e0` | `#33363d` | `text.secondary` | Body copy, markdown, diff context |
| `--text-3` | `#8a8f98` | `#5c6066` | `text.muted` | Metadata, PR numbers, counts |
| `--text-4` | `#62666d` | `#6b6f76` | `text.subtle` | Secondary hints, gutter numbers |
| `--accent` | `#5e6ad2` | `#5e6ad2` | `AccentColor` / `accent` | Primary actions, active indicators |
| `--accent-fg` | `#ffffff` | `#ffffff` | `accent.fg` | Text on accent fills |
| `--ok` / `--add` | `#4cb782` | `#1d7f50` | `ok` / `add` | Approved, CI passing, added lines |
| `--bad` / `--del` | `#eb5757` | `#c62828` | `bad` / `del` | Changes requested, CI failing, deleted lines |
| `--wait` | `#f2c94c` | `#8a6200` | `wait` | Pending checks, queued, review required |
| `--diffs-dark-bg` | `#111214` | `#ffffff` | `diff.bg` | Diff viewport surface |
| `--radius` | `6px` | `6px` | `border-radius=6` | Buttons, chips, inputs, badges |

### Typography
- **UI**: Inter / system sans-serif, 13px (`0.8125rem`) / 1.5 line-height, tabular digits (`font-variant-numeric="tabular-nums"`) for PR numbers, +/- counts, line numbers, and badges.
- **Code / Diff**: `ui-monospace` (Berkeley Mono / SF Mono / system monospace), 12px (`0.75rem`), 18px exact line height (`line-height="1rem"` + `1px` vertical padding) so chunked rows (`CHUNK_LINES = 64`) keep exact virtualization heights.

### Themes (`app.forma` axes + `setScheme`)
- **Appearance**: Dark (default, `#0f1011`), Light (`#ffffff`), System.
- **Dark palette** (ported from `src/themes.ts`): PR Review Dark (`#0f1011`), GitHub Dark (`#0d1117`), Tokyo Night (`#1a1b26`).

## Screen & Anatomy Mapping

- **Inbox (Home)**: Desktop's top view switcher (`Review` / `Mine` with counts) becomes two prominent top tabs (`Review requests` and `My open PRs`) with live counts, followed by the search input and smart filter chips (`All`, `Ready`, `Attention`). Each row mirrors `#pr-list li`: status badge (approved ✓, changes requested !, pending ◐, draft ◌), CI check indicator, repo tag, `#number`, title, `+add −del` delta, and relative age.
- **PR Detail (`Overview` / `Files` / `Diff`)**: Desktop's 3-pane layout (list + description + diff/inspector) maps to a pushed PR route with a 3-segment switcher (`Overview`, `Files`, `Diff`) and a sticky one-thumb bottom review bar (`Approve`, `Changes`, `Comment` + pending inline count).
- **Inline Comments**: Tapping any diff line opens an inline comment sheet anchored to `file:line`; pending comments render inline right beneath the file's diff with a `Pending` badge and delete control, and are bundled into the review submission (`POST /pulls/{n}/reviews`).
- **Settings**: Token paste stored in platform secure store (`secret.keep github_token`, Android Keystore-backed), Fixture / Live GitHub switch, Public PR quick-open (unauthenticated), Theme & Appearance controls, and a Debug fixture state switch (`Normal` / `Loading` / `Empty` / `Error`).

## Desktop → Mobile Action & Gesture Mapping

| Desktop action | Desktop shortcut (`src/main.ts` / `src/commands.ts`) | Mobile gesture / control |
|---|---|---|
| Switch queue (`Review` / `Mine`) | Sidebar / View buttons | Top tabs: **Review requests** / **My open PRs** |
| Filter PRs by text | `/` | Search input at top of inbox |
| Smart filters (`All` / `Ready` / `Attention`) | `⌥0`, `⌥1`, `⌥4` | Filter chips under search bar |
| Refresh queue | `r` / `⌘R` | Pull-to-refresh on inbox list (or Refresh button) |
| Open PR | `Enter` / Click row | Tap PR row |
| Next / Previous PR | `j` / `k` (`↓` / `↑`) | Prev / Next PR buttons in PR header (plus `j`/`k` on hardware keyboard) |
| Next / Previous file in diff | `n` / `p` (`]c` / `[c`, `⌥↓` / `⌥↑`) | **Swipe left / right** on diff view, or Prev / Next file bar buttons |
| Jump to specific file | Click file in inspector | **Files** tab → tap any file row (jumps straight to file in **Diff**) |
| Collapse / expand file | `x` / Click file header | Tap file header row (large >1500-line & generated files start collapsed) |
| Wrap vs horizontal scroll diff | `s` (diff style) | **Wrap / Scroll** toggle button in Diff toolbar |
| Inline comment on line | Click diff line gutter | **Tap diff line** → inline comment composer sheet anchored to line |
| Submit review (Approve / Request changes / Comment) | `a` (Approve), `c` (Comment) | Sticky bottom thumb bar (**Approve** / **Changes** / **Comment**) → review sheet |
| Quick approve from list | `a` | **Swipe right** on PR row → **Approve** |
| Mark reviewed / Dequeue from list | `⇧Q` (Dequeue) | **Swipe left** on PR row → **Dequeue** (if queued) or **Reviewed** |
| Enter multi-select mode | `e` / `⇧V` (Visual mode) | **Long-press** any PR row (or tap **Select** in header) |
| Toggle row in multi-select | `e` / `⇧J` / `⇧K` | **Tap** any PR row while in multi-select mode |
| Select all visible / Clear selection | `⌘A` / `Esc` | **All** / **Clear** buttons in bottom bulk bar |
| Bulk Approve / Merge / Dequeue / Fix / Close | `⇧A`, `⌘↵`/`m`, `⇧Q`, `⇧F`, `⇧W` | Sticky bottom **Bulk action bar** → **Bulk confirm sheet** listing selected PRs |
| Choose theme | `t` / `⌘⇧L` | **Settings** → Appearance & Palette |
| Go back / close sheet | `Esc` / `q` / `⌘[` | System back gesture / Back button / Cancel |
