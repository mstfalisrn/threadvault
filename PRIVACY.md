# Privacy policy

ThreadVault is a local tool. It has no backend, no account system and no analytics.

## What it reads

Only the page you point it at, and only after you open the panel and press **Export**:

- the conversation data the site already shows to your own signed-in session
  (`chatgpt.com`, `claude.ai`, `gemini.google.com`),
- the files attached to those conversations, downloaded from the same sites,
- the rendered page, to find file cards that the site's API does not expose.

## What it stores

One ZIP file in your Downloads folder. Nothing else. Preferences (for example the list page size)
are kept in `chrome.storage.local` on your machine.

## What it sends

Requests go to the site you are exporting from and to the file hosts that site uses for your
attachments (for example `files.oaiusercontent.com`). No request is made to any other server, and
no data is sent to the developer or to a third party.

## What it never does

- No telemetry, no crash reporting, no remote configuration.
- No selling, sharing or uploading of conversation content.
- No access to other tabs, other sites or your browsing history.

## Removing your data

Delete the ZIP, or remove the extension from `chrome://extensions`. Its local preferences are
removed with it.

## Contact

Mustafa Ali Şirin — open an issue on this repository.
