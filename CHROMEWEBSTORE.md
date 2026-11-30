# Chrome Web Store Listing — ThreadVault

> Last Updated: 2026-11-27

## Store Listing

**Extension Name**

ThreadVault — AI Chat Exporter

**Short Description**

Export complete ChatGPT, Claude and Gemini conversations with every attachment into one ZIP.

**Detailed Description**

ThreadVault saves a whole AI conversation — every message, code block, table, image and attached
document — as one tidy folder you can keep forever.

Most chat tools only give you copy and paste. ThreadVault gives you an archive: a Markdown file of
the full transcript, a standalone HTML copy you can open in any browser, a JSON file for your own
tools, and the original files you uploaded, all inside a single ZIP.

WHAT YOU CAN DO

• Export one conversation or a whole batch at once
• Filter your history by keyword or date before exporting
• Keep the original attachments — PDFs, documents, spreadsheets, images
• Read Word, Excel and PowerPoint content as text inside the archive, without opening the office suite
• Keep the documents ChatGPT creates for you, not just the ones you upload
• Read the archive later without an internet connection or an account
• Choose Markdown, HTML or JSON for each export, or all three

HOW IT WORKS

1. Open ChatGPT, Claude or Gemini and sign in as usual.
2. Click the ThreadVault icon to open the side panel.
3. Pick the conversations you want, then press Export.
4. The ZIP appears in your Downloads folder.

Every conversation becomes its own folder, and the archive includes an index page so you can browse
what you saved.

PRIVACY

ThreadVault runs entirely in your browser. It has no server, no account and no analytics. It reads
only the conversations you already see in your own session, and writes only to your own disk. Your
data is never sent anywhere, and nothing is sold or shared.

SUPPORT

Questions, bugs or a site that changed its layout: open an issue on the project's GitHub page.

**Category**

Productivity

**Single Purpose**

Exports your own AI chat conversations, together with their attachments, into a local archive file.

**Primary Language**

English

## Graphics & Assets

| Asset | Dimensions | Status | Filename |
|-------|-----------|--------|----------|
| Store Icon | 128×128 PNG | ✅ Ready | `icons/icon-128.png` |
| Screenshot 1 | 1280×800 | 🟡 Needs capture | side panel listing conversations |
| Screenshot 2 | 1280×800 | 🟡 Needs capture | export in progress with file counter |
| Screenshot 3 | 1280×800 | 🟡 Needs capture | opened `index.html` of a finished archive |
| Screenshot 4 | 1280×800 | 🟡 Needs capture | a `conversation.html` with code and attachments |
| Small Promo Tile | 440×280 | ⬜ Not created | |

### Screenshot Notes

Show the product, not a logo. Screenshot 1 should show the side panel against a real conversation,
with several rows ticked. Screenshot 2 should show the progress line naming a file being downloaded.
Screenshots 3 and 4 prove the output is a real, usable archive.

## Permissions Justification

| Permission | Type | Justification |
|------------|------|---------------|
| `tabs` | permissions | The side panel needs the address of the tab it is attached to in order to choose the right reader for the site. Temporary background tabs are opened only to harvest Gemini conversations that have no history API. |
| `scripting` | permissions | The extraction routine is injected into the current tab when you press Export or Refresh. It is never injected on page load and never runs on a site you are not exporting from. |
| `downloads` | permissions | Saves the finished ZIP archive to the user's Downloads folder. |
| `storage` | permissions | Remembers the user's page-size preference between sessions. No conversation content is stored. |
| `https://chatgpt.com/*` | host_permissions | Reads the conversation list and transcript from the user's own ChatGPT session, and downloads the files the user attached. |
| `https://chat.openai.com/*` | host_permissions | Same as above for the legacy ChatGPT domain, which still redirects there for existing sessions. |
| `https://*.oaiusercontent.com/*` | host_permissions | ChatGPT serves uploaded and generated files from this host; the file bytes are fetched from here when an attachment is included in the archive. |
| `https://claude.ai/*` | host_permissions | Reads the conversation list, transcript and attachments from the user's own Claude session. |
| `https://gemini.google.com/*` | host_permissions | Reads the rendered conversation from the page and opens temporary tabs to load each selected chat. |
| `https://*.googleusercontent.com/*` | host_permissions | Gemini stores uploaded and generated images on this host; they are fetched from here when included in the archive. |

## Privacy & Data Use

### Data Collection

**Does the extension collect user data?** No

| Data Type | Collected? | Transmitted Off-Device? | Purpose | Shared with Third Parties? |
|-----------|-----------|------------------------|---------|---------------------------|
| Personally identifiable info | No | No | — | No |
| Health info | No | No | — | No |
| Financial info | No | No | — | No |
| Authentication info | No | No | — | No |
| Personal communications | No | No | — | No |
| Location | No | No | — | No |
| Web history | No | No | — | No |
| User activity | No | No | — | No |
| Website content | No | No | — | No |

Conversation content is read in the user's browser and written straight to a local file. It is never
transmitted to the developer or to any third party, and no analytics or crash reporting is present.

### Data Use Certification

- [x] Data is NOT sold to third parties
- [x] Data is NOT used for purposes unrelated to the extension's core functionality
- [x] Data is NOT used for creditworthiness or lending purposes

## Privacy Policy

**Privacy Policy URL**

_Not yet hosted — required before submission._

## Distribution

**Visibility**: Unlisted for the first submission, Public once screenshots are ready.
**Regions**: All regions

## Developer Info

**Publisher Name**: Mustafa Ali Şirin

**Contact Email**: _fill before submission_

**Support URL / Email**: GitHub issues for the project repository

**Homepage URL**: _optional_

## Version History

| Version | Date | Changes | Status |
|---------|------|---------|--------|
| 1.9.0 | 2026-11-29 | Grid detection by variance (works on white sheets); honest attachment counts in the manifest | Draft |
| 1.8.0 | 2026-11-29 | Saves document sources written in the conversation (heredoc blocks) as text under documents/ | Draft |
| 1.7.0 | 2026-11-29 | Detects contact sheets (grids of page cards) and re-lays them into one continuous column | Draft |
| 1.6.0 | 2026-11-29 | Stitches sliced screenshots (name-1.png, name-2.png…) into one tall image per page | Draft |
| 1.5.0 | 2026-11-29 | Re-opens a conversation in a background tab when the transcript was not rendered, waits for it, then harvests the file cards | Draft |
| 1.4.0 | 2026-11-29 | Click capturer: a 60-second "capture a download" mode grabs files whose link only exists after you click the card; chips without an href are clicked automatically; DOM diagnostics in export notes | Draft |
| 1.3.0 | 2026-11-29 | Recovers attachments parked on hidden tool messages; writes a structural diagnostic file when referenced files cannot be resolved | Draft |
| 1.2.0 | 2026-11-29 | Recovers generated files whose download only exists after a click: the extension clicks the file chip, cancels the browser download and stores the file itself; shadow-DOM aware | Draft |
| 1.1.1 | 2026-11-29 | Files ChatGPT generates (Word, Markdown, JSON) are recovered from the page's download cards even though the conversation API omits them; relative download links resolved correctly | Draft |
| 1.1.0 | 2026-11-28 | File types detected from bytes (a Word file served behind an image placeholder is saved as .docx); Word/Excel/PowerPoint text extracted into the archive; side panel falls back to a tab on browsers without the side panel API; fixed extension ID | Draft |
| 1.0.0 | 2026-11-27 | First release: ChatGPT, Claude and Gemini export; Markdown/HTML/JSON; attachments; batch export; index page | Superseded |

## Review Notes

### Known Issues / Limitations

- Gemini has no public conversation API, so its reader parses the rendered page and scrolls the
  history into view before capturing. On very long chats this takes a few seconds.
- Individual attachments larger than 20 MB are skipped by design and reported in the archive's
  export notes.
- The extension works only on the three supported domains; it does nothing anywhere else and shows
  a message instead of requesting more permissions.

### Rejection History

None yet.
