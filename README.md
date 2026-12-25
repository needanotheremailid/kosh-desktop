# Kosh

**From papers to a manuscript, in one local workspace.**

Kosh is a free, open-source research desk for Windows. Keep your papers, reading notes, citations and manuscript together, with a clear route back from your writing to the sources behind it.

**[Download for Windows](https://github.com/needanotheremailid/kosh-desktop/releases/download/v1.0.0-rc.9/Kosh-1.0.0-rc.9-Setup.exe)** · [Website](https://prateekguptasurgery.com/sidequests/kosh) · [User guide](USER_GUIDE.md)

Requires 64-bit Windows 11 and .NET Framework. Includes a dedicated offline Electron desktop window (no Edge profile-lock hangs) and needs no administrator rights.

![Kosh Overview page with cards to continue the latest draft and paper, the next actions, and the seven research steps with their saved counts](assets/screenshots/kosh-overview-100rc9.png)

*Overview opens with your latest draft and paper, then what to do next. The sidebar follows the same seven steps.*

## How it works

Choose a workspace. **Overview** takes you back to your latest draft and paper and suggests what to do next. The sidebar follows seven steps, also on **Ctrl+1** to **Ctrl+7**:

1. **Find.** Search indexes, look up a DOI or PMID, import files or add bibliography records. Kosh keeps managed copies of imported documents.
2. **Screen.** Save criteria, preview abstracts or opening extracted text, record title/abstract and full-text decisions with reasons and history, and export your flow summary or CSV screening log. Screening is manual.
3. **Read.** Choose a source, turn and zoom PDF pages with the keyboard or mouse wheel, hide the side panes, search passages, save highlights and comments, and return to the page where you stopped.
4. **Extract.** Record evidence in a simple table, or choose your own typed columns. Exact PDF quotes are checked against their page, and a click takes you back to the highlighted words. Export to CSV or XLSX.
5. **Synthesise.** Select included sources, prepare a reading packet, compare saved evidence and structured dataset rows, start a checklist or hand selected sources and a question to Agent assistance.
6. **Write.** Headings, lists, tables and author-year citations take shape as you type. Keep a source beside your draft, find and replace, and compare saved revisions. Export to Word, PDF, Markdown, HTML or LaTeX, or export reference records.
7. **Verify.** Attach exact supporting passages to draft citations as claim links, run a read-only 6-category pre-submission writing & clean-language audit, track a 4-phase clean-room methods audit, and manage your local Venue & Reviewer Pack. You decide whether a source supports a claim.

![Kosh Extract page in Custom columns mode, with typed columns and verified quote badges](assets/screenshots/kosh-extract-100rc9.png)

*Choose your own columns. Each verified quote jumps back to its passage on the original PDF page.*

<details>
<summary>See Screen, Read, Verify and Venue Pack</summary>

![Kosh Screen page with flow counts, stage tabs, opening-text previews and Include, Maybe and Exclude buttons beside each example source](assets/screenshots/kosh-screen-100rc9.png)

![Kosh Read page with an example PDF page, a highlighted passage, zoom controls and saved passages](assets/screenshots/kosh-reading-100rc9.png)

![Kosh Verify page with claim review, read-only 6-category writing audit, clean public language check and 4-phase methods audit](assets/screenshots/kosh-verify-100rc9.png)

![Kosh Venue and Reviewer Pack showing primary and fallback venues, rubric notes and repeat-author must-cite coverage](assets/screenshots/kosh-venue-pack-100rc9.png)

</details>

## Keep the source beside your writing

Open **Source beside** in Write to read, highlight and cite while keeping your draft in view. **Cite this page** and **Cite in draft** insert at your cursor without replacing selected text. Type **@** in a draft to choose a citation; it appears as its author and year, and a double-click opens its source.

![Kosh formatted draft with author-year citations beside its original PDF source](assets/screenshots/kosh-writing-100rc9.png)

*Write with the original source beside your draft and cite without leaving the page.*

Find commands, sources, drafts and passages with **Ctrl+K**. Use **Find** for files, DOI or PMID lookups, pasted reference lists and bibliography files. [User guide](USER_GUIDE.md).

## Tools for the whole research workflow

| What you need to do | What Kosh provides |
| --- | --- |
| Organise a library | Workspaces, tags, reading states, favourites, collection labels, filters and sorting |
| Find a paper | Search PubMed, Crossref, Europe PMC and OpenAlex; review catalogue metadata before importing it |
| Work with scanned pages | Create a local OCR copy, then inspect the recognised text against the page |
| Find a passage | Text search and optional local semantic search with an installed embedding model |
| Check a claim | Attach an exact source passage to a selected sentence and record your own review; changed text can flag an earlier check as stale |
| Handle reviewer comments | Keep comments, planned changes and responses linked to saved draft passages, then export a response letter |
| Review a project | Check saved drafts for unresolved references, missing metadata and outstanding recorded claim reviews |
| Recover your work | Autosave, saved revisions, local backup/restore and optional automatic backups while Kosh is open |
| Share a workspace | Export a portable workspace ZIP; importing restores it as a separate workspace |
| Work with an agent | Use the CLI or 80 MCP tools, including structured dataset curation, writing/methods audits, venue packs, reading, screening, writing and export operations |
| Edit a chosen folder | Review an agent's proposed changes to selected text files and approve the exact changes before they are applied |
| Learn the controls | Getting started, Help, hover explanations you can turn off, and an installation check |

Citation metadata, OCR and generated writing still need your review. Claim-review labels record your judgement; they do not certify that a source supports a conclusion. [Detailed capabilities and boundaries](FEATURES.md).

<details>
<summary>See citation and export options</summary>

![Kosh export controls for citation styles and document formats](assets/screenshots/kosh-export-options-100rc9.png)

Choose your citation style, manuscript settings and output format in **Exports & backup**. Native Word citation fields use Word's own bibliography styles; the standard exports use CSL.

</details>

## Choose your workspace

Kosh has three layouts, each available in light and dark themes.

- **Broadsheet:** a wide workspace.
- **Stacks:** a compact style.
- **Commonplace:** a centred reading and writing column.

All three use the same research-path sidebar.

<details>
<summary>See all three layouts</summary>

**Broadsheet**

![Kosh library in Broadsheet](assets/screenshots/kosh-library-100rc9.png)

**Stacks**

![Kosh library in Stacks](assets/screenshots/kosh-stacks-100rc9.png)

**Commonplace**

![Kosh library in Commonplace](assets/screenshots/kosh-commonplace-100rc9.png)

</details>

## Watch the workflow

![Kosh walkthrough showing reading, writing, export and the three layouts](assets/presentation/Kosh%20Walkthrough.gif)

[Watch or download the 32-second video](https://github.com/needanotheremailid/kosh-desktop/raw/refs/heads/main/assets/presentation/Kosh%20Walkthrough.mp4). A silent, captioned tour of the working app and an actual PDF export. It was recorded on 1.0.0-rc.1, before the research-path sidebar; the screenshots above show the current interface.

## Local first, with optional AI

Your library is stored on your computer. Kosh has no application account, telemetry or cloud sync. Reading, writing, citations, exports and local backups work without AI.

For AI assistance, use an installed local Ollama model or your own authenticated Codex or Claude CLI. Preview the content to be sent, review the returned proposal, and choose whether to save an alternative or apply an eligible edit. Provider access, charges and limits are separate from Kosh.

Online literature searches send the query or identifier you submit. Optional style retrieval and update checks contact their named sources when you request them. Codex or Claude assistance sends approved content to that provider; its CLI may also include instructions or environment metadata. Local files and backup ZIPs are not encrypted. See the [user guide](USER_GUIDE.md) and [security information](SECURITY.md).

## Start with one paper

1. Download the installer and open Kosh. The document runtime, citation processor, OCR language data and offline TeX resources are included.
2. Follow **Getting started** to create your first workspace and import a paper.
3. Save a passage, write a short note, insert its citation and export a draft.
4. Choose a local backup location when you are ready to keep working.

Your library starts empty. Screenshots and the walkthrough use nonclinical example material. No AI account or separate Python, Node or TeX installation is needed for the core workflow.

<details>
<summary>Download details</summary>

Current package: **1.0.0-rc.9 (release candidate)**. The installer is not code-signed, so Windows may show an unknown-publisher warning.

[Release and files](https://github.com/needanotheremailid/kosh-desktop/releases/tag/v1.0.0-rc.9) · [SHA-256 checksums](https://github.com/needanotheremailid/kosh-desktop/releases/download/v1.0.0-rc.9/SHA256SUMS.txt)

Run this in PowerShell from the folder containing the installer, then compare it with the published checksum:

```powershell
(Get-FileHash .\Kosh-1.0.0-rc.9-Setup.exe -Algorithm SHA256).Hash
```

A matching checksum confirms transfer consistency with the published file; it does not verify the publisher.

</details>

## Open source and credits

Kosh is free under **AGPL-3.0-only**. Your papers and notes are not relicensed. [Licence](LICENSE).

Built with assistance from **OpenAI Codex**, **Anthropic Claude** (including Claude Opus & Sonnet), and **Google Gemini**. The research-workspace inspiration came from **Beeblio by Al Harkan**; no Beeblio application code or assets were copied. Included document, desktop shell, citation and runtime components retain their own credits and licences. [Full credits](CREDITS.md) · [Third-party notices](THIRD_PARTY.md).

[Build from source](BUILDING.md) · [Agent interface](AGENT_API.md) · [Contribute](CONTRIBUTING.md) · [Report a bug](https://github.com/needanotheremailid/kosh-desktop/issues/new?template=bug_report.yml) · [Media provenance](assets/presentation/README.md)
