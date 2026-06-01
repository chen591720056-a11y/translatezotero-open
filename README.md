# Translate for Zotero CN Word

Translate for Zotero CN Word is a third-party adaptation of
[windingwind/zotero-pdf-translate](https://github.com/windingwind/zotero-pdf-translate).
It keeps the upstream AGPL-3.0-or-later license and attribution, but uses an
independent Zotero add-on identity so it can be installed alongside the original
plugin without sharing signatures, preferences, runtime globals, or cache files.

## Identity

- Add-on name: `Translate for Zotero CN Word`
- Add-on ID: `zoteropdftranslate-cnword@local`
- Runtime instance: `Zotero.PDFTranslateCNWord`
- Preferences prefix: `extensions.zotero.ZoteroPDFTranslateCNWord`
- XPI name: `zotero-pdf-translate-cnword-<version>.xpi`

## Added Features

- Persistent local translation cache under the Zotero data directory:
  `zotero-pdf-translate-cnword/cache/`
- MinerU-based Chinese Word export for public URLs and local Zotero attachments.
- Generated DOCX output under:
  `zotero-pdf-translate-cnword/exports/`
- MinerU Token preference stored only in local Zotero preferences.
- Shift-click on the MinerU Word menu commands forces regeneration instead of
  reusing an existing local DOCX record.

## Build

```bash
npm install
npm run build
```

The build output is written to `build/zotero-pdf-translate-cnword-1.0.0.xpi`.

## MinerU Notes

The MinerU integration uses the precise API documented at
https://mineru.net/apiManage/docs:

- Public URLs: `POST /api/v4/extract/task/batch`
- Local files: `POST /api/v4/file-urls/batch`, then `PUT` to the signed upload URL
- Result polling: `GET /api/v4/extract-results/batch/{batch_id}`

Default options are `model_version: "vlm"`, formula/table extraction enabled,
OCR disabled, and `extra_formats: ["docx"]`. Local files larger than 200 MB are
rejected before upload.

## Security

Do not hard-code API tokens. Configure the MinerU Token in Zotero settings after
installing the plugin. The token is not included in source, README examples, or
build artifacts.

## Upstream Attribution

This fork is based on `windingwind/zotero-pdf-translate`, originally authored by
windingwind and contributors. The upstream project is licensed under
AGPL-3.0-or-later; this adaptation remains under the same license.
