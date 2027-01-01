# AEM Command Line Interface (`aem`)

## Status

[![codecov](https://img.shields.io/codecov/c/github/adobe/helix-cli.svg)](https://codecov.io/gh/adobe/helix-cli)
![GitHub Actions Workflow Status](https://img.shields.io/github/actions/workflow/status/adobe/helix-cli/main.yaml)
[![GitHub license](https://img.shields.io/github/license/adobe/helix-cli.svg)](https://github.com/adobe/helix-cli/blob/master/LICENSE.txt)
[![GitHub issues](https://img.shields.io/github/issues/adobe/helix-cli.svg)](https://github.com/adobe/helix-cli/issues)

The AEM Command Line Interface allows web developers to create, develop, and deploy digital experiences using the Adobe Experience Manager Sites feature Edge Delivery Services. Some of this functionality was known as Franklin or Project Helix before.

## Installation

Install `aem` as a global command. You need Node 18 or newer.

```bash
npm install -g @adobe/aem-cli
```

If this fails with `File exists: /opt/homebrew/bin/hlx`, please [see here](#npm-install-fails-with-file-exists-opthomebrewbinhlx).

## Quick Start

```
$ aem --help
Usage: aem <command> [options]

Commands:
  aem up       Run a AEM development server
  aem import   Run the AEM import server
  aem content  Manage local da.live content

Options:
  --version                Show version number                         [boolean]
  --log-file, --logFile    Log file (use "-" for stdout)  [array] [default: "-"]
  --log-level, --logLevel  Log level
        [string] [choices: "silly", "debug", "verbose", "info", "warn", "error"]
                                                               [default: "info"]
  --tls-key, --tlsKey      Path to .key file (for enabling TLS)        [string]
  --tls-cert, --tlsCert    Path to .pem file (for enabling TLS)        [string]
  --help                   Show help                                   [boolean]

use <command> --help to get command specific details.

for more information, find our manual at https://github.com/adobe/helix-cli
```

## Starting development

```
$ cd <my-cool-project>
$ aem up
```

### automatically open the browser

The `--open` argument takes a path, eg `--open=/products/`, will cause the browser to be openend
at the specific location. Disable with `--no-open'.`

### experimental local content Studio

This experimental checkout adds a local-first project workflow. With this checkout's
CLI linked as `aem`, open an existing EDS project with:

```bash
cd /path/to/my-site
aem studio
```

Or run `aem studio /path/to/my-site` without changing folders. The short command
opens the browser, chooses an available local port and does not stop other servers.
Run `aem studio` outside an AEM project to open **Local sites** without
configuring a project first. Add an existing project or create one from there.
`aem up --studio` remains supported with its existing server defaults.
Studio keeps a configured EDS content origin
for connected preview; projects with local content but no origin use local mode.
Use `--local` to force local-only rendering, `--no-open` to stay in the terminal,
or `--open '/.aem/cli/studio?path=/products'` to open a particular page.

Click the workspace name in the header to open **Local sites**. The searchable
dashboard remembers projects opened with Studio and shows their local folders,
EDS URLs and running state. **Add site** can open an existing EDS/Git project or
create the pinned Adobe boilerplate in a new folder. An optional EDS preview/live
URL imports content over HTTP when `content/` is absent; existing content is kept.
Switching sites checks for unsaved edits before leaving the current workspace.

GitHub and DA icon links appear on every site card and beside the project name.
GitHub uses the project's Git remote; DA uses its saved content connection.
When opening a project without a DA destination, Studio asks for `organization/site`
or a DA URL such as `https://da.live/#/organization/site`. The destination is saved
privately and reused on later opens. Cancel leaves the DA header icon available
to finish setup. Saving this link does not import or publish content; **Connect DA
publishing** remains a separate, authenticated action and prefills the saved destination.
Unconfigured connections appear as unavailable icons rather than guessed links.

The private site registry lives in `~/.aem/aem-studio/sites/`; new projects default
to `~/.aem/aem-studio/projects/`. Existing projects stay where they are. Registry
records contain paths and connection metadata, not authentication tokens.
Missing project folders are hidden from the dashboard; their saved records and
workspace content are kept in case the folder becomes available again.
Dashboard-started sites use separate loopback ports and stop with the CLI that
launched them; their files and registry entries remain available to reopen.
Workspace, Outline and Content/Code changes share compact tree rows, hierarchy guides,
icons and selection styling. Outline sections can collapse without editing content.

To create and immediately open a new project from the terminal:

```bash
aem studio --new          # creates ./my-aem-site
aem studio --new my-site  # chooses a different new folder
```

These are alternatives, not sequential commands. `--new` downloads the pinned
official Adobe boilerplate, initializes Git, adds starter pages, navigation, and
footer, then runs Studio inside the new project. No separate `create`, dependency
install, or `--local` flag is needed to start authoring. Existing destinations
are never overwritten. After stopping the server, run `cd my-site` (or
`cd my-aem-site`) and `aem studio` to reopen it. Install the project's npm
dependencies separately when using its development tools or npm scripts.

**Code stays in your EDS repository; content stays in Studio.** Each opened
repository has a private workspace keyed by its canonical local path:

```text
/path/to/my-site/
  blocks/
  scripts/
  styles/
~/.aem/aem-studio/workspaces/<project-id>/
  project.json
  content/
    index.html
```

`project.json` identifies the original code repository; Studio does not clone or
relocate it. On first open, an existing untracked `content/` directory is moved
into the workspace, including local edits, import baselines, media and any nested
content Git history. Conflicting content folders or code-tracked content stop
migration without overwriting either copy. No content symlink or Studio ignore
entry is added to the code repository. Subsequent content edits leave code Git
status unchanged. The `aem content` commands also use this workspace after onboarding;
repositories not opened in Studio retain their existing `content/` workflow.

For an existing EDS site without local content, `aem up --studio` automatically reads
the site's sitemap (including nested sitemap indexes), downloads undecorated
`.plain.html` pages over HTTP, and stores editable documents in the workspace's `content/`.
This is the same workflow for DA-backed sites and sites with other content sources:
Studio does not clone the DA repository, create a content Git repository, download
all DA assets, or require DA sign-in to import public pages. It uses
`--url` when supplied, otherwise the project-inferred preview origin. If no source
can be determined, it asks for the preview or live site URL. In a non-interactive
terminal, supply it explicitly:

```bash
aem up --studio --url https://your-existing-site.example
```

An HTTP 401 starts the existing EDS browser sign-in through Adobe/Okta, using the
running local server for the state-checked callback. The Helix site token is saved
privately to the workspace's `.hlx/.hlx-token`, outside the code repository, and reused for
sitemap, page, and preview requests. Expired tokens trigger sign-in again.
`--no-open` prints the local sign-in URL instead of opening a browser. Tokens are
never stored in imported HTML or the import-source record.

This authenticates EDS content access, not an application's separate login or
session cookies. Cross-origin sign-in redirects and full login pages are reported
instead of being copied into editable documents.

The source is remembered in the workspace's `content/.aem-studio.json`. Subsequent starts reuse
the local documents without another import. To discover additional pages or retry
failed downloads, run `aem up --studio --import-content`; existing local pages are
never replaced or deleted. Imported content is stored outside the site's code Git
repository. Workspace content pages and project JS/CSS take precedence over the
remote origin; resources not available locally can still fall back to it.

This imports EDS page structure, not the browser's decorated DOM or scripts.
Referenced images, data endpoints, and other remote assets are not an offline
mirror. Navigation/footer fragments are also requested when available.

Connecting DA for uploads is separate from importing local pages and must not
replace those pages. Sitemap imports do not create a DA publishing connection or
guess a DA destination. The advanced standalone `aem content clone` command remains
available for existing content-history workflows, but is not part of Studio
onboarding or a prerequisite for local authoring. Use extension-less page paths
such as `/products`.

Studio's **Changes** panel separates **Content** and **Code** into tabs, with
collapsible folder trees and per-file comparisons. Checking a Content file or
clicking its name opens the diff in the right pane; an already-selected file
also opens its comparison when you return to Content. Unchanged imported pages
are excluded from the change count using their saved import hashes, independently
of whether they have ever been uploaded to DA. Selecting a file can read its DA
source but never uploads it or skips the explicit upload review.

Changes hides the authoring editor and expands the review workspace. Content
comparisons show read-only authoring views side by side, with removed/previous
content in red and added/new content in green. Compact controls keep the document
in view; **About** explains the comparison without occupying a permanent row.
**Your edits** compares against a
verified snapshot from import or the last upload, avoiding unrelated differences
introduced by HTTP import transformations. Choose **DA source** for the full
remote-source comparison; this is also the fallback when no verified snapshot is
available. Uploads still send the full saved document, not a semantic patch.
Change counts and **Previous change** / **Next change** locate authored
edits, including links, images and block structure. An unloaded DA baseline offers
**Review DA version**; this selects the file and reviews it with the current
selection without uploading anything. Unsaved editor changes are explicitly
excluded until saved. Highlights cover authored body content, not HTML metadata.
**Edit page** returns directly to the selected document, preserving an existing
unsaved draft when that page is already open. **Revert file** restores the whole
saved local file to its verified import or last-uploaded snapshot after confirmation.
It is unavailable with an unsaved draft or without a verified baseline, rejects
concurrent external edits, and never modifies DA or Git. It does not revert
individual highlights. The close button (**Back to preview**) returns to Pages.
Code comparisons remain source-based; the
Code tab contains the Git commit message and push action. Publishing controls
stay separate from the scrolling file tree. Content selections survive refresh,
but uploading still requires a matching DA review. Account details collapse
after sign-in, and routine feedback appears in the workspace status strip
instead of covering the document.

In **Changes → Content**, choose **Sign in with Adobe** to explicitly open Adobe
IMS in your browser. The local callback validates a one-time state and caches the
token privately under `.hlx/`, excluded from Git. Successful sign-in closes the
Studio-opened popup and returns focus to Studio. If automatic closing is blocked,
the callback offers a return link and redirects back to Studio. Authentication
never uploads content. You can cancel or retry from Studio.
Port 9898 must be available for the registered local callback.

Alternatively, configure `AEM_DA_TOKEN` in the Studio server's environment, or
supply an existing valid project-cached DA token. Environment tokens take precedence.
Enter the DA `organization/site` and choose **Connect DA publishing**.
All content operations use server-side DA APIs; they do not clone content.
The token must have access to that DA destination; it is never returned to the UI
or included in content or code commits. Background DA requests never open a
browser; only the explicit sign-in action does.

Select the local documents to send, choose **Review selected files**, inspect
their comparisons against the current DA source, then confirm **Push content to DA**.
Unselected pages are not uploaded. Studio checks the remote source again before
writing and refuses to overwrite a newer remote edit. Updating DA source does not
invoke the EDS live-publish API. Code is committed and pushed separately to the
current Git branch; use a feature branch when testing.

When signed in with GitHub in Studio, code pushes to GitHub use that selected
account, not another account cached by Git or SSH. Switching accounts takes
effect on the next push. Authentication is supplied only to the Git process,
not written to the repository's configuration. If a push fails after the local
commit succeeds, **Changes → Code** keeps the committed-but-unpushed files visible
with comparisons against the tracked remote branch. Retry **Push code commits**
to send the existing commits; Studio does not create another commit unless there
are new uncommitted changes.

In **Changes → Code**, select a changed file and use **Open in editor** to open it
in VS Code, Cursor or Zed. The dropdown is also available in the code comparison.
The chosen application must already be installed; your browser may ask permission
to open its local protocol link. This does not install software, alter the file,
commit or push. Deleted, unavailable and protected files cannot be opened this way.

For the **open page**, use **EDS Preview** and **Publish** in the page header beside
**Save**, or **Changes → Content**, after pushing its saved content to DA.
EDS Preview fetches the latest DA source without changing live content.
Publish requires a separate **Publish live** confirmation, refreshes EDS preview
first, then publishes that version. It does not publish other pages or upload
local edits automatically. Saved changes that have not reached DA and unsaved
browser drafts must be resolved first.

Each successful action opens a fresh, cache-busted preview/live page and reloads
the local preview without remounting the authoring editor. A compact external-link
icon remains available if the browser blocks the new tab. The preview header's
external-link icon opens the remote live page, not localhost; the embedded
preview continues to use local content and code. DA uploads and manual local
preview refreshes also reload the local preview with a fresh URL.
Existing Adobe credentials are reused; EDS permissions are checked separately
from DA upload access. Start Studio with a canonical `aem.page`/`aem.live` URL
(or legacy `hlx.page`/`hlx.live` URL) to establish the EDS destination. Studio
does not guess it from custom domains, the DA repository or the code Git remote.

To run directly from an unlinked CLI checkout, replace `aem` with
`node /path/to/helix-cli/index.js`; run `npm ci` in the CLI checkout first.
The separate `aem create my-site` command remains available for scaffolding
without starting a server. No remote repository, authoring connection, or
published site is created automatically. These experimental commands are not
promised in the published CLI release.

Studio supports page creation, copying and deletion, shared fragments,
section/block outline navigation, text formatting, block insertion, variants,
rows and columns, and unified Undo/Redo for typing, formatting and structural
changes. Undo restores the caret and recognizes a return to the saved version;
redo is cleared when a different edit starts. Use Ctrl/Command Z to undo,
Ctrl Y or Command/Ctrl Shift Z to redo. Formatting tools show the current
selection's bold, italic and list state, and **Clear formatting** removes inline
formatting without removing text. Headings keep the weight defined by their text
style rather than adding inline CSS. The block catalog combines project code
with the current Adobe block collection fetched from GitHub. **Refresh collection**
explicitly reloads the remote inventory. Counts distinguish all collection blocks
from those not yet installed; installed blocks can appear in both sources.
Discovery first uses an authenticated local `gh` CLI when available, falling back
to GitHub's public API without requiring another sign-in. External example previews
load the collection site's live HTML, JavaScript and CSS; they do not render a
bundled copy or the card's layout sketch.
Catalog discovery, installation and sample downloads require network; installed
project blocks can be reused offline. Each installation uses the fetched catalog's
exact revision, includes provenance and its license, and does not replace the
project's runtime with shared helpers.

Use the sparkle action on an Outline block to **create and compare AI variants**.
Connect a local assistant, describe an alternative, then compare actual rendered
desktop or mobile previews against the current local code using the same authored
content. Each alternative and its original JS/CSS snapshot live under
`~/.aem/aem-studio/workspaces/<project-id>/variants/`, outside the EDS repository.
A preview-only file overlay resolves the chosen version without symlinks or
changes to active code. **Finalize version** replaces only that block's shared
JS/CSS locally, affecting every use of the block; nothing is published. Saved
versions remain available after finalization: apply another version, create more,
or **Restore original**. Studio refuses to overwrite intervening local edits.

#### Developer workspace (hidden preview)

The Developer workspace is temporarily hidden from the Studio rail to keep the
current experience focused on local authoring. Its implementation and tests are
retained for later evaluation; these tools are not part of the current demo scope.

- **Block inspector** connects current authored markup to the saved preview's
  decorated DOM, variant classes and installed JS/CSS. Enable click inspection
  explicitly; blocks match by name and occurrence, so unsaved reordering can
  make that match approximate.
- **Page checks** inspect the rendered page for heading, image, control, fragment
  and block-loading problems and show measured navigation/resource timings.
  These checks are not Lighthouse, field Core Web Vitals or a complete
  accessibility audit; cached and cross-origin resource reporting is incomplete.
- **Configuration** explains locally available code, content and site connections,
  configuration-file findings and Configuration Service/repoless possibilities.
  It does not fetch private Admin settings or claim that local files prove the
  active remote configuration.
- **Block playground** renders saved project samples with your installed block
  code and variant classes, separately from the authored page. Optional real PNG
  captures use an already-installed local Chrome/Chromium in a fresh private
  profile. No browser is downloaded. Set a baseline explicitly to compare captures
  at the same sample, variant and viewport; reported PNG equality is not a
  pixel-difference score. Session captures are temporary; local baselines persist
  in the project's private Studio cache.
- **Query index** browses a configured source site's JSON index with pagination,
  text filtering and optional sheet selection. The default index contains
  published/live records even on an `aem.page` host; preview indexing is opt-in.
  Filtering scans at most 1,000 records and labels incomplete totals.
- **Project library** discovers reusable saved block samples and variants in your
  own pages. Previewing is read-only; **Insert sample** creates an unsaved,
  undoable edit. Discovery is bounded and reports when its scan limit is reached.

Block catalog thumbnails are lightweight **Layout sketches**, not screenshots of
your project or downloaded previews. Select an available preview to load the
actual external example inside Studio.

#### Reusing Blocks UI

Open **Blocks → Blocks UI** in Studio to browse the
[Blocks UI library](https://gargadobe.github.io/blocks-ui/). **Insert** copies the
canonical component into `blocks/<name>/` and adds editable sample content;
**Save locally** renders it through the normal AEM preview. The default source
is the published registry. This filter alone contacts Blocks UI; the existing
Project/Collection workflow is unchanged.

For local development across both checkouts, generate the registry
once and point the Studio server at the Blocks UI checkout:

```bash
cd /path/to/blocks-ui
npm run registry
cd /path/to/your-aem-site
AEM_BLOCKS_UI_PATH=/path/to/blocks-ui aem up --local --studio
```

With an unlinked CLI checkout, replace `aem` with
`node /path/to/helix-cli/index.js`. The local source reads the current
component HTML/CSS/JS directly; rebuild the registry when adding catalog entries.
Installed components are **copy-and-own snapshots**, not live links: later library
edits do not change installed blocks. Samples and code work offline after installation
(externally hosted sample photos still need network).

The adapter calls the original decorator inside an open shadow root with private
foundation styles. It does not install a second loader, change `scripts/aem.js`,
or apply global resets to the AEM site. Canonical code stays unchanged under
`_blocks-ui/`; `.aem-blocks-ui.json` records its version and source hashes.
Existing same-name blocks are marked as conflicts and never replaced. Header
and footer remain AEM fragments; contact-form is excluded because Studio strips
authored forms. These leave 13 reusable content blocks.

**License:** Blocks UI currently has a pending-license notice, not an Apache
grant. The installer preserves it as `LICENSE.blocks-ui`. Resolve distribution
rights before publishing or distributing installed Blocks UI code.

Saves stay in `content/` and do not publish or push anything. Review the Git diff
before using the existing content push workflow. If another editor changes the
file, Studio refuses the stale save; **Reload latest** discards local unsaved
edits after confirmation and loads the current file. Use **Save** or
Command-S / Control-S to refresh the real site preview.

Drag the sidebar/editor or editor/preview divider to change desktop pane widths.
Focused dividers support Left/Right arrows, Shift for larger steps, and Home/End
for their limits. Double-click a divider to reset the layout. Widths are remembered
in the browser; narrow screens retain the Edit/Preview switch.

The **Ask AI** button in the left rail opens the **AI assistant** in
place of the sidebar panel. It is wider than the other panels and remembers its
own width when you drag the sidebar divider; press Escape or the close button to
return to the previous panel. It discovers installed GitHub Copilot, Gemini CLI, and OpenCode
executables on the development server's `PATH`, without running them or reading
credentials, and remembers the agent you used last. Choose **Connect** to start a
native [Agent Client Protocol](https://agentclientprotocol.com/) conversation in
this project. Pick a quick prompt or type a message (Enter sends, Shift+Enter adds
a line). The current page and the block or section selected in the editor are sent
as context; click the selection chip to leave it out. Replies render formatted
text, tool activity is grouped into a live step list, and plans show as a
checklist. Tool requests appear as approval cards with a colored diff or the
command to run; choose **Allow** (Ctrl/⌘ Enter) or **Deny** for each one, or
**Allow all** to approve it and every later request. The **Auto-approve** switch
under the message box does the same for the whole conversation: Studio answers
each request with the agent's one-time allow option, marks those steps **Auto**,
and remembers the switch for your next conversation. **Stop**
cancels the current turn without ending the conversation. Each finished turn lists
the files it changed with a shortcut to **Review changes**, and refreshes the
block catalog, page list, and rendered preview. The editor reloads only when there
are no unsaved browser edits; otherwise Studio preserves those edits and asks you
to review the disk changes.
The assistant header always identifies the page open in the editor and whether it
has an unsaved draft. A project-scoped **aem-studio MCP server** gives the native
agent live editor context and tools for opening/creating pages, creating/inserting
blocks, saving, undo/redo, switching panels, DA upload, EDS preview/live publish,
and opening the current page URL. For example: “Create a block, insert it on this
page, save, push this page to DA, preview it, publish it, and open the live URL.”
Studio executes editor tools in the originating browser, rejects stale actions,
and requires separate author confirmation for local structural changes, DA upload,
live publishing, and opening a new tab. Auto-approve does not bypass these dialogs.
DA publishing must already be connected. New block JS/CSS remains local until
separately committed and pushed to the project's Git repository; DA upload and
EDS delivery do not deploy local code.
For legacy content repositories with other changed pages, the assistant first
asks to enable API-only uploads to the existing DA destination. This preserves
local pages and legacy Git history, then separately reviews and confirms uploading
only the current page.

**Create page from PDF** starts a prompt for an absolute local PDF path, including
paths beginning with `~/`. The connected agent can request text extraction through
Studio; an explicit confirmation is required before sharing that text with the
agent. PDFs must be regular files, not symbolic links, no larger than 10 MB, with
at most 40 pages and 60,000 extracted text characters. Password-protected and scanned-only
documents are unsupported. Studio extracts text in page order, not images, layout
or OCR, and does not upload the original PDF. Document text is treated as untrusted
source material, not instructions. Creating and saving a page does not upload it
to DA, publish it or deploy block code; those remain separate actions.

**Disconnect** ends the conversation, but does not undo files already changed.
For GitHub Copilot and OpenCode, **Continue in your terminal** (the terminal icon
in the assistant header, or the button after a conversation ends) shows the
session ID and a ready-to-paste command, such as
`cd <project> && copilot --resume <session-id>` or
`cd <project> && opencode --session <session-id>`, that resumes the same
conversation in the CLI with its history. **Copy and hand off** copies the
command and disconnects Studio so only one place uses the conversation.

**Conversations** opens automatically saved, project-scoped transcripts under
`~/.aem/aem-studio/workspaces/<project-id>/conversations/`. These are local,
read-only display histories, separate from the coding agent's resumable sessions;
opening one never replays approvals, edits or publishing actions. Generated page
and block artifacts link to available local previews or archived block source
and screenshots. Current previews are labeled as such because files may have
changed since the conversation; recorded output is not presented as a live
snapshot. Transcripts may contain prompts, replies, sketches and generated source,
so keep this private workspace out of shared repositories.

**Draw a block** (in the message box and quick prompts, once an image-capable agent
such as Copilot or OpenCode is connected) opens a canvas with pen, eraser,
rectangle, ellipse, line and text-label tools, four colors, three stroke sizes,
and undo, redo and clear. Name the block, add optional notes, and choose
**Create block**: the sketch is sent to the agent as an image, and it writes
`blocks/<name>/<name>.js`, `<name>.css` and sample content in
`blocks/<name>/_studio/sample.html`. **Add colors and theme automatically** (on by
default, remembered) treats the sketch as a wireframe: Studio reads the `:root`
theme tokens and button styles from `styles/styles.css` and `styles/lazy-styles.css`
and asks the agent to style the block with them instead of copying pen strokes;
turn it off to keep the styling close to the sketch. During that turn, Studio approves edits
inside `blocks/<name>/` and reads automatically; anything else, including
commands, still asks you. When the agent finishes, a review opens with the block
rendered in your project styles (desktop or mobile). **Accept block** adds it to
the Blocks panel, where **Insert** uses the sample content; **Discard** deletes
`blocks/<name>/`; **Decide later** keeps it pending, with **Review block** in the
conversation. Drawn blocks stay out of the Blocks catalog until accepted.
An idle connection closes after 30 minutes.

The agent uses its existing CLI sign-in and configuration. Connecting may send
project content to its configured model and lets its tools modify files under
the CLI's existing permissions; this is **not a sandbox**. Studio does not add
CLI auto-approval flags or persist permission grants in the CLI's configuration.
Auto-approve also runs commands without asking, so use it only with trusted
projects and prompts. Check requested commands or diffs, and review Git changes
before publishing. Restart the server if newly
installed tools are absent from its PATH.

Studio is disabled by default and requires a loopback bind address. It is an
experimental authoring workbench, not a visual CSS designer, hosted collaboration
service, or hosted publishing platform. It does not edit `--html-folder` drafts.
Authored scripts are blocked in the editing document; project scripts run in
the separate site preview. Open trusted projects only.

### browser console log forwarding

The `--forward-browser-logs` flag enables forwarding of browser console messages (log, error, warn, info) to the terminal. This is particularly useful for debugging client-side issues without having to open the browser's developer tools.

```
$ aem up --forward-browser-logs
```

When enabled, browser console messages will appear in your terminal with the following format:
```
[Browser:error] 2025-07-27T10:30:45.123Z http://localhost:3000/script.js:42 Error message here
```

This feature is especially helpful when:
- Debugging JavaScript errors in a headless environment
- Monitoring client-side behavior during development
- Working with AI coding assistants that need visibility into both server and client logs

### html folder for content preview

The `--html-folder` option enables serving HTML files without extensions, useful for previewing content changes when you don't have access to the authoring system.

```
$ aem up --html-folder drafts                      # serves at /drafts/*
$ aem up --html-folder html --html-mount /       # serves at /* (root)
$ aem up --html-folder drafts --html-mount /preview # serves at /preview/*
```

Use `--html-mount` to control the URL path where files are served. Without it, files are served at `/FOLDER/*`.

This enables two features:

1. **Extension-less URLs**: Access `/drafts/page` (or `/page` with root mount) to serve the corresponding `.html` file
2. **Plain HTML with metadata**: Create `.plain.html` files that are automatically wrapped with proper HTML structure and metadata processing

#### Plain HTML files (.plain.html)

Plain HTML files contain only the main content and an optional metadata block. The CLI automatically:
- Wraps content in `<html><head><body><header><main><footer>` structure
- Merges in `head.html` content
- The metadata block is removed from the rendered content and converted to meta tags in the `<head>`.

When a request resolves to `<stem>`, the CLI looks up `<stem>.html` first and falls back to `<stem>.plain.html`. Pass `--preferPlainHtml` to reverse this order — useful when you keep both files side-by-side and want the plain version to win:

```
$ aem up --html-folder drafts --preferPlainHtml
```

### setting up a self-signed cert for using https

1. create the certificate


```
$ openssl req -new -newkey rsa:4096 -x509 -sha256 -days 365 -nodes -out server.crt -keyout server.key -subj "/CN=localhost"
```

this will create 2 files: `server.crt` and `server.key`

Alternatively, if your browser does not trust the certificate, you can use mkcert to generate a trusted certificate:
```bash
# Install mkcert via Homebrew or your preferred method, then run:
mkcert -cert-file server.crt -key-file server.key localhost 127.0.0.1
```

2. start aem with tls support

```
$ aem up --tls-cert server.crt --tls-key server.key
    ___    ________  ___                          __      __ v14.26.1
   /   |  / ____/  |/  /  _____(_)___ ___  __  __/ /___ _/ /_____  _____
  / /| | / __/ / /|_/ /  / ___/ / __ `__ \/ / / / / __ `/ __/ __ \/ ___/
 / ___ |/ /___/ /  / /  (__  ) / / / / / / /_/ / / /_/ / /_/ /_/ / /
/_/  |_/_____/_/  /_/  /____/_/_/ /_/ /_/\__,_/_/\__,_/\__/\____/_/

info: Starting AEM dev server v14.26.1
info: Local AEM dev server up and running: https://localhost:3000/
```

3. (optional) Add arguments to .env file:

```
$ echo -e "AEM_TLS_CERT=server.crt\nAEM_TLS_KEY=server.key" >> .env
```

### environment

All the command arguments can also be specified via environment variables. the `.env` file is
loaded automatically.

example:

`.env`
```dotenv
AEM_OPEN=/products
AEM_PORT=8080
AEM_PAGES_URL=https://stage.myproject.com
```

#### HTTP Proxy

In order to use a HTTP proxy (eg behind a corporate firewall), you can set the respective environment variables:

`NO_PROXY` is a list of host names (optionally with a port). If the input URL matches any of the entries in `NO_PROXY`, then the input URL should be fetched by a direct request (i.e. without a proxy).

Matching follows the following rules:

`NO_PROXY=*` disables all proxies.
Space and commas may be used to separate the entries in the `NO_PROXY` list.
If `NO_PROXY` does not contain any entries, then proxies are never disabled.
If a port is added after the host name, then the ports must match. If the URL does not have an explicit port name, the protocol's default port is used.
Generally, the proxy is only disabled if the host name is an exact match for an entry in the `NO_PROXY` list. The only exceptions are entries that start with a dot or with a wildcard; then the proxy is disabled if the host name ends with the entry.
See test.js for examples of what should match and what does not.

`*_PROXY`
The environment variable used for the proxy depends on the protocol of the URL. For example, https://example.com uses the "https" protocol, and therefore the proxy to be used is `HTTPS_PROXY` (NOT `HTTP_PROXY`, which is only used for http:-URLs).

If present, `ALL_PROXY` is used as fallback if there is no other match.

#### Global

| option | variable | default | description |
|--------|----------|---------|-------------|
| `--log-file` | `AEM_LOG_FILE` | `-` | Log file. use `-` to log to stdout |
| `--log-level` | `AEM_LOG_LEVEL` | `info` | Log level |

#### Up command

| option            | variable            | default     | description                                                 |
|-------------------|---------------------|-------------|-------------------------------------------------------------|
| `--port`          | `AEM_PORT`          | `3000`      | Development server port                                     |
| `--addr`          | `AEM_ADDR`          | `127.0.0.1` | Development server bind address                             |
| `--livereload`    | `AEM_LIVERELOAD`    | `true`      | Enable automatic reloading of modified sources in browser.  |
| `--no-livereload` | `AEM_NO_LIVERELOAD` | `false`     | Disable live-reload.                                        |
| `--forward-browser-logs` | `AEM_FORWARD_BROWSER_LOGS` | `false` | Forward browser console logs to terminal.            |
| `--html-folder`   | `AEM_HTML_FOLDER`   | undefined   | Serve HTML files from folder without extensions. |
| `--html-mount`    | `AEM_HTML_MOUNT`    | `/FOLDER`   | URL path where html-folder files are served. |
| `--prefer-plain-html` | `AEM_PREFER_PLAIN_HTML` | `false` | Prefer `<stem>.plain.html` over `<stem>.html` when both exist. |
| `--open`          | `AEM_OPEN`          | `/`         | Open a browser window at specified path after server start. |
| `--no-open`       | `AEM_NO_OPEN`       | `false`     | Disable automatic opening of browser window.                |
| `--tls-key`       | `AEM_TLS_KEY`       | undefined   | Path to .key file (for enabling TLS)                        |
| `--tls-cert`      | `AEM_TLS_CERT`      | undefined   | Path to .pem file (for enabling TLS)                        |

In Git worktrees, the default port is derived from the branch name (3000-3999) to
reduce conflicts between worktrees. An explicit `--port` or `AEM_PORT` setting
(including in `.env`) overrides this automatic selection, even when set to `3000`.
Command-line options take precedence over environment variables.

## Starting an import

The AEM Importer is an application that supports importing content to AEM.

```
$ cd <my-cool-project>
$ aem import
```

Read the full AEM Importer [documentation](https://github.com/adobe/helix-importer-ui).

## Managing content

The `aem content` commands let you check out content from da.live locally, make bulk edits, and push changes back. The local content lives in a `content/` folder in your project.

| Command | Description |
|---------|-------------|
| `aem content clone` | Clone da.live content locally into `content/` |
| `aem content status` | Show locally added, modified, and deleted content files |
| `aem content diff` | Show diff between local and remote content |
| `aem content merge` | Merge remote content into local files |
| `aem content add` | Stage changes in `content/` (like `git add`) |
| `aem content commit` | Commit staged changes in `content/` (like `git commit`) |
| `aem content push` | Push committed `content/` changes to da.live (use `content add` & `content commit` first) |

### Local content serving

When a `content/` folder is present, `aem up` automatically serves content from it first, falling back to the proxy for any files not found locally. HTML files in `content/` are wrapped with `head.html` and have their metadata blocks processed, so pages render the same way they would when served from da.live.

# Developing AEM CLI

## Testing

You can use `npm run check` to run the tests and check whether your code adheres
to the aem-cli coding style.

### Browser Injectables

Browser-injected scripts (LiveReload and console log forwarding) are maintained in a separate sub-project at `packages/browser-injectables/`. This isolation keeps browser testing dependencies separate from the main CLI.

#### Development
- Injectable scripts are in `packages/browser-injectables/src/`
- No build step required - scripts are used directly
- Browser tests run only when injectable code changes

#### Testing Browser Injectables
```bash
cd packages/browser-injectables
npm install
npm test
```

# Troubleshooting

## `aem up` fails with `unable to get local issuer certificate`

This error occurs when the server certificate is not trusted by Node.js. The typical
cause is that connections to the server `*.aem.page` and `*.hlx.page` are intercepted
by an enterprise proxy or firewall which is trying to inspect the traffic.

These proxies use a private certificate authority (CA) to sign the certificates of the
servers they intercept. To make Node.js trust the server certificate, you need to add
the CA certificate to the list of trusted CAs.

### Option 1: Using IT-provided CA certificate

The CA certificate is typically provided by your IT department. You can ask them for
the CA certificate and save it to a file, e.g. `my-ca.crt`.

Then you can use the [`NODE_EXTRA_CA_CERTS`](https://nodejs.org/docs/latest/api/cli.html) environment variable to make Node.js trust
the CA certificate:

```bash
export NODE_EXTRA_CA_CERTS=my-ca.crt
aem up
```

### Option 2: Extracting certificate from browser

If you don't have access to the CA certificate from your IT department, you can extract it directly
from your browser:

1. Access the AEM admin URL in your browser (e.g., `https://admin.hlx.page/sidekick/owner-name/repo-name/github-branch-name/config.json`)
2. Click on the padlock icon in the address bar and view the certificate details
3. Export the certificate chain as a Base64 encoded `.pem` file
4. Save it to a directory (e.g., `certs/hlx.page.pem`)
5. Set the environment variable and run aem:

```bash
export NODE_EXTRA_CA_CERTS=./certs/hlx.page.pem
aem up
```

On Windows, use `set` instead of `export`:
```cmd
set NODE_EXTRA_CA_CERTS=./certs/hlx.page.pem
aem up
```

Either approach will make Node.js trust the server certificate and `aem up` should work.

## `npm install` fails with `File exists: /opt/homebrew/bin/hlx`

If you try to install `@adobe/aem-cli`: 

```
> npm install -g @adobe/aem-cli
...
npm error EEXIST: file already exists
npm error File exists: /opt/homebrew/bin/hlx
npm error Remove the existing file and try again, or run npm
```

This can happen when you previously had installed this tool under its old package name [@adobe/helix-cli](https://www.npmjs.com/package/@adobe/helix-cli). Starting with version 15.0.0, this tool was renamed `aem` and published as `@adobe/aem-cli`. The previous `@adobe/helix-cli` has been deprecated. However, the new package still provides the command line binary under the old name `hlx` in addition to `aem`, for backwards compatibility, which can lead to the npm install error.

To solve, first uninstall the old version, then install again with the new name:

```
npm uninstall -g @adobe/helix-cli
npm install -g @adobe/aem-cli
```

