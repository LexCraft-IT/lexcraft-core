# Work: the document editor — saving, versions, annotated copies of PDFs, qualified signatures

Status: design, 14 December 2026, on the owner's answers of the same day (G-794…G-797). Desktop app only (local mode).
It extends `2026-12-07-work-documents-design.md` (the «documents spec», B2) and `2026-12-10-work-document-templates-design.md`
(the «templates spec», B4), and changes nothing online. The shell's side is lexcraft-app's; the page's side is
lexcraft-web's; this file is the contract the three meet on.

## The owner's answers (14 December, verbatim)

- **G-794**, the editor's bar: «La nostra, corta, con «Tutti i comandi…» per il resto». The bar is drawn by the
  rifinitura work (R11, G-818: the sheet stays white in the dark theme, the bar is short); this design gives it the one
  command that opens all of WordCraft's (§3.3).
- **G-795**, saving: «Di continuo (bozza cifrata) più una versione a ogni chiusura e «Salva come versione» a mano».
- **G-796**, PDFs: «Sì». A PDF that was filed or received is annotated only in a copy; the original is never touched.
- **G-797**, signing: «Subito la qualificata (PAdES/CAdES, smart card o remota)». Not the graphic signature nor the Mac's
  own certificate, which were the proposal.

The decisions it rests on, from the documents spec: **G-697** (a file lives only in the app's encrypted store; nothing
readable stays outside it), **G-621/G-644** (client data never reach LexCraft's servers), **G-613** (encrypted at
rest), **G-698** (100 MB per file), **G-699** (deleted for good only from the trash).

## Where it stops

**Inside:** a Word document (`.docx`) edited in the app with WordCraft, saved continuously as an encrypted draft, made
a version on closing and on «Salva come versione»; a PDF annotated with PdfCraft in a copy that is a document of its
own, linked to the original; «Esporta in PDF» of a Word document as a document made by the app; a qualified signature,
PAdES on a PDF and CAdES (`.p7m`) on any file, with the lawyer's smart card or token, then with a remote signature
once the owner chooses the provider (§9.6); the verification of a signed file, ours or received.

**Outside:** filing itself (the PCT envelope, the PEC to the court's address, the receipts), the time stamp
(CAdES-T/PAdES-T), long-term validation (LT/LTA), signing on the web, a signature that is only drawn, the Mac's
keychain certificate, editing a spreadsheet or a presentation, OCR, redaction (it comes with PdfCraft, in a design of
its own: a black box over text leaves the text in the file), comparing two versions.

## Risks first

- **A draft is a client's paper too.** It is stored as a version is: encrypted with a key of its own, under a random
  id, in the store (documents spec §4). Nothing of it is ever written in clear: not on the disk, not in the browser's
  storage, not in a log.
- **The engines run in the page, with the page's rights.** WordCraft and PdfCraft are WebAssembly in the app's own
  document (same-document host mode, `data-host="page"`): any script of the page can drive them, and they can call
  whatever the page can. They are therefore pinned exactly (a release, its SHA-256), built by their upstream and
  checked at our build, and they are served by the local server from the web's files, never from the network. The
  page's policy gains `'wasm-unsafe-eval'` and nothing else (§3.1). They are MIT/Apache-2.0.
- **The browser's storage.** WordCraft keeps its preferences in `localStorage` (`wordcraft.ui`); the spike (§12, PR 1)
  checks that no document name and no content lands in `localStorage`, `IndexedDB` or the cache storage of the
  window, and the page clears the engines' recent lists on close.
- **A PDF from a counterparty is untrusted input** to PdfCraft, as it is to the preview (documents spec §8.2). PdfCraft
  runs with its scripts off; a PDF's JavaScript and its links never run in the app.
- **A signature binds the lawyer.** What is signed must be what the lawyer saw: the server signs only the bytes of a
  stored version, named by document and number, and the shell's PIN window names the document and the signer before
  the PIN is typed (§9.4). The PIN never reaches the page, the server or a log: it is typed in the shell's own window
  and goes only to the token.
- **Remote signing sends the hash, never the document** (§9.6). Only a digest of the signed attributes leaves the
  computer, to the provider the lawyer has a contract with; no LexCraft server is on the way.
- **Verification reaches the network** (the EU trusted list, the CA's OCSP or CRL). Those are public services and
  learn which certificate is being checked, never the document. Without the network the verification says what it
  could not check.
- **The database and the store are two things** (documents spec §4): a draft's file is written first, its row after;
  a file with no row is swept at launch.

## 1. What is added

| Table | What a row is |
| --- | --- |
| `WorkDocumentDraft` (new) | The draft of one document being edited: the file the editor last handed over, encrypted, overwritten at every save |
| `WorkDocument` (new columns) | `copyOfId`, `copyOfNumber`, `madeBy`: what document and version it was made from, and how |
| `WorkDocumentVersion` (new columns) | `source`, `baseNumber`, `signature`: how the version came to be, from which version, and what signature its bytes carry |

### 1.1 `WorkDocumentDraft`

| Field | Type | Class; mirror | Notes |
| --- | --- | --- | --- |
| `id` | uuid | non-personal; never | Also the name of its file in the store; a new id at every save (the old file is removed after the row moves) |
| `registerId`, `documentId` | uuid | non-personal; never | One draft per document and member (`@@unique([documentId, memberId])`) |
| `memberId` | uuid? | personal; never | Whose editing it is |
| `baseNumber` | int | non-personal; never | The version the editing started from |
| `fileName` | text | pseudonymisable; never | The name the engine gave the file |
| `size` | int | non-personal; never | |
| `wrappedKey` | bytes | personal; never | As a version's |
| `session` | uuid | non-personal; never | The editor's session that holds it (§2.4) |
| `heldUntil` | datetime | non-personal; never | The session's hold, renewed at every save |
| `version`, `createdAt`, `updatedAt` | | as every Work row | |

A draft is never mirrored: it is work in progress, and it becomes a version (which follows the documents spec's rules)
or nothing.

### 1.2 New columns of `WorkDocument`

| Field | Type | Class; mirror | Notes |
| --- | --- | --- | --- |
| `copyOfId` | uuid? | non-personal; yes | The document it was made from; same practice. Not a relation (SQLite would rebuild the table) |
| `copyOfNumber` | int? | non-personal; yes | That document's version |
| `madeBy` | text? | non-personal; yes | `annotations` (a PDF's annotated copy, §5) or `pdf` (a Word document exported to PDF, §6); null for anything else |

### 1.3 New columns of `WorkDocumentVersion`

| Field | Type | Class; mirror | Notes |
| --- | --- | --- | --- |
| `source` | text? | non-personal; yes | null: imported or uploaded (as today); `editor-close`, `editor-manual`, `editor-recovered` (§2), `signature` (§9) |
| `baseNumber` | int? | non-personal; yes | The version it was edited or signed from |
| `signature` | text? | non-personal; yes | `pades` or `cades`, read from the bytes when the version is written, whoever wrote it (§10.1); null: none found |

Written once, as every version's field.

## 2. Saving (G-795)

### 2.1 The three moments

| Moment | What the page does | What the server does |
| --- | --- | --- |
| **Continuously** | When the engine says the document changed (`dirty`), after 3 s without typing and at most every 30 s, it asks the engine to save and sends the bytes it hands over | Overwrites the draft (`PUT /documents/:id/draft`) |
| **On closing** | Leaving the editor (another page, the document's tab closed, the window closed): a last save, then the commit | Makes the draft a version, `source = editor-close`, and removes the draft |
| **«Salva come versione»** | A last save, then the commit with the lawyer's note | A version, `source = editor-manual`, with the note; a new draft starts at the next change |

- **A version only for a change.** The page sends a draft only after a `dirty` from the engine; a document opened and
  closed without a change leaves no draft and makes no version.
- **A closing the page did not see** (the app quit, the computer stopped): the draft stays. At the next launch, behind
  the one-time steps' gate, every draft whose hold has expired becomes a version, `source = editor-recovered`, with the
  note «Salvata alla riapertura dell'app». Nothing written is lost, and the rule «a version at every closing» holds.
- **What the lawyer sees** (words for the bar; where they sit is the bar's): «Salvato · cifrato sul computer», «Modifiche
  da salvare» while a save is pending, «Non salvato: spazio su disco esaurito» on a 503 (the engine keeps the document
  in memory and the page retries every 30 s), and the current version, «versione 4».

### 2.2 Versions

- The version made from a draft is a new version of the same document (documents spec §2.2) with `baseNumber`, the
  version the editing started from.
- **If the document moved meanwhile** (a version was uploaded by hand while the editor was open): the commit still
  makes a new version on top, and its note begins «Da v3». Versions are never overwritten, so nothing is lost; the page
  says so on the commit's answer. A second document is not made: two documents for one act is the confusion versions
  exist to avoid.
- The «Versioni» list of a document shows each version's `source` in words: «Importata», «Alla chiusura», «Salvata a
  mano», «Ripresa alla riapertura», «Firmata».

### 2.3 What the editor opens

Opening a document opens its draft if the member has one (the editing goes on where it stopped), else its current
version. The answer says which, and the page says «Bozza non ancora salvata come versione» when it is the draft.

### 2.4 One editor at a time

A draft is held by one editor session (`session`, `heldUntil` = now + 2 min, renewed at every save and by a
`POST /documents/:id/draft/hold` every 60 s while the editor is open). Another session that opens the same document
while the hold stands gets it read-only, with «Aperto in un'altra finestra». A hold that expires frees the draft.

## 3. Opening the engines (the page's side, lexcraft-web)

### 3.1 How they are served

- WordCraft's and PdfCraft's web builds (`wordcraft-web-<v>.zip`, `pdfcraft-web-<v>.zip` from their GitHub releases)
  are fetched at the web's build by a script with each archive's version and SHA-256 written in it, as the shell does
  with Node (`fetch-node.mjs`). A mismatch stops the build. They land under `engines/` of the web's build and are
  served by the local server like every file of the web.
- They are loaded only by the editor's page and only in the app (`isLocalMode`); the web online never loads them.
- The local server's page policy (`apps/server/src/local/server.ts`) gains `'wasm-unsafe-eval'` in `script-src`.
  Nothing else: the engines fetch nothing from outside, which the spike checks with the policy on.
- `?author=` is the member's name as the profile says it: the author of comments and tracked changes.

### 3.2 The bridge

Same-document host mode (WordCraft's and PdfCraft's `packaging/web/README.md`): the page gives the engine a canvas with
`data-host="page"`, listens on it for `ready`, `save`, `dirty` and `failed`, and sends `open` with the bytes from
`GET /documents/:id/editing` (§7). Every `save` the engine emits goes to the draft, but an export to another format
(`saveAs` false with another extension: PDF, plain text) goes to §6.

### 3.3 «Tutti i comandi…» (G-794)

The engine runs in Focus (`view.focus`), which hides its ribbon. «Tutti i comandi…» in our bar runs
`wordcraft.execute("ui.focusRibbon", { value: true })`: WordCraft's whole ribbon drops over the page, as its own «⋯»
does, and goes away on a click on the page. The short bar's other verbs are WordCraft commands too (`window.wordcraft`,
`craft-web-api`). The spike checks the command names on the pinned release.

## 4. Which files the editor opens

| The current version is | The editor | Saves to |
| --- | --- | --- |
| A Word file (`.docx`; `.doc`, `.odt`, `.rtf` are converted by WordCraft and saved as `.docx`, the document then taking the new name) | WordCraft | the document's draft |
| A PDF (by its first bytes, as the preview) | PdfCraft, for annotations | the annotated copy's draft (§5) |
| A signed envelope (`.p7m`) | none: the verification and the content (§10) | — |
| Anything else | none: «Apri» downloads it, as today | — |

## 5. A PDF's annotated copy (G-796)

- **The original is never written by the editor.** A PDF document receives no version from the editor; the server
  refuses a draft on it (409 `document_original`).
- **The first save makes the copy.** When PdfCraft first hands over bytes, the server makes a new document in the same
  practice, folder, proceeding and event: name «<name> (annotato).pdf», `madeBy = annotations`, `copyOfId` and
  `copyOfNumber` the original and its version. The bytes go to the copy's draft; from then on it is saved as §2.
- **One copy per original.** Opening the original again opens its copy, with «Apri l'originale» beside it (read-only).
  If the original got a new version after the copy was made, the page says «La copia annota la versione 2» and offers
  «Nuova copia dalla versione 3».
- **The copy is a document.** It can be renamed, moved, exported, trashed; it is listed under the original
  («Copia annotata»). Trashing the original does not trash the copy, and the copy keeps its link to a trashed id
  (shown as «originale nel cestino»).
- Signing a copy is refused (409 `document_copy`): what is signed is an act, and an annotated copy is a working paper.

## 6. «Esporta in PDF» of a Word document

The filing act is a native PDF made from the text (§9.1). In the editor, «Esporta in PDF» asks WordCraft for the PDF
(its own export) and the server stores it as a document made by the app: name «<name>.pdf», `madeBy = pdf`,
`copyOfId`/`copyOfNumber` the Word document and the version it was exported from (the draft is first made a version,
`editor-manual`, so the PDF always names a version). Exporting again adds a version to the same PDF document. The PDF
is what is signed (§9).

## 7. The routes

Under `/api/work`, local mode only, with the rules of the members spec §6 (zod, fixed Italian messages, a `version` on
every write, uuids guarded).

| Route | What |
| --- | --- |
| `GET /documents/:id/editing` | What the editor opens (§2.3): `{ document, from: 'draft' \| 'version', number, readOnly, heldBy }`, then the bytes with `GET /documents/:id/editing/content` (a download, as every file) |
| `PUT /documents/:id/draft` | multipart: `file`, `session`, `base` (the version it started from). Creates or overwrites the member's draft. For a PDF document: creates the copy on first save (§5) and answers its id. 200, `{ draft: { size, updatedAt }, document }` |
| `POST /documents/:id/draft/hold` | `{ session }`: renews the hold |
| `POST /documents/:id/draft/commit` | `{ session, version, note?, source: 'editor-close' \| 'editor-manual' }`: the draft becomes a version; 201, `DocumentDetail` |
| `DELETE /documents/:id/draft?session=` | «Scarta le modifiche»: the draft and its file go; nothing else changes |
| `POST /documents/:id/export-pdf` | multipart: `file` (WordCraft's PDF), `version` (the Word document's): §6; 201, the PDF document |
| `GET /signing/devices` | §9.4: the certificates the shell sees on the tokens |
| `POST /documents/:id/sign` | `{ version, format: 'pades' \| 'cades', device: { kind: 'card', certificate } \| { kind: 'remote', … } }`: §9; 201, `DocumentDetail` |
| `GET /documents/:id/verification?number=` | §10: the signatures of a version, verified |
| `GET /documents/:id/envelope-content?number=` | §10.2: a `.p7m`'s content, as a download |

Errors, beside the documents spec's: 409 `document_original` (a draft on an original PDF), 409 `document_copy`
(signing an annotated copy), 409 `document_held` (a draft held by another session), 409 `document_draft_missing`
(commit with no draft), 409 `signature_cancelled` (the lawyer closed the PIN window), 409 `signature_device_missing`
(the token was removed), 422 `signature_failed` (the token or the provider refused; the reason in fixed words, never
the token's text), 503 `signature_unavailable` (no shell: the server started outside the app).

## 8. The types

```ts
type VersionSource = 'editor-close' | 'editor-manual' | 'editor-recovered' | 'signature';
interface DocumentVersion { /* documents spec §9, plus: */ source: VersionSource | null; baseNumber: number | null; signature: 'pades' | 'cades' | null }
interface Document { /* documents spec §9, plus: */ copyOf: { id: string; number: number } | null; madeBy: 'annotations' | 'pdf' | null }
interface Editing { document: DocumentDetail; from: 'draft' | 'version'; number: number; readOnly: boolean; heldBy: 'other-session' | null; editor: 'wordcraft' | 'pdfcraft' | null }
interface SigningDevice { kind: 'card'; certificate: string /* SHA-256 of the DER, hex */; subject: string; issuer: string; notAfter: string; qualified: boolean; token: string }
interface Verification { signatures: SignatureCheck[]; checkedAt: string; network: boolean }
interface SignatureCheck {
  format: 'pades' | 'cades';
  signer: { name: string; fiscalCode: string | null; issuer: string };
  signedAt: string | null;                // the time the signer declared; not a time stamp
  integrity: 'valid' | 'invalid';         // the hash and the signature value
  coversWholeFile: boolean | null;        // PAdES: the byte range covers the whole file (nothing appended after)
  qualified: 'yes' | 'no' | 'unknown';    // QcCompliance and QSCD in the certificate, and the issuer on the trusted list
  chain: 'trusted' | 'untrusted' | 'unknown';
  revocation: 'good' | 'revoked' | 'unknown';
  algorithm: 'sha256' | string;
  problems: string[];                      // fixed Italian sentences
}
```

## 9. The qualified signature (G-797)

### 9.1 What the PCT asks, and where each rule comes from

Read at the source on 14 December 2026: the «Specifiche tecniche previste dall'articolo 34, comma 1, del D.M. 21
febbraio 2011 n. 44», DGSIA provvedimento of 7 August 2024, prot. m_dg.DOG07.07/08/2024.0004292 (on the PST, page
«Specifiche Tecniche ex art. 34 DM 44/2011 - Provvedimento 7 agosto 2024», contentId ACC3429; in force 30 September
2024), with its two corrections of 16 September 2024 (prot. 0004740: art. 27 c. 1 and art. 17 c. 4) and of 30 October
2024 (prot. 0005785: art. 19 c. 12 c), neither of which touches the articles below. They replace the 2014 text, where
the same rule was art. 12.

| Rule | Source |
| --- | --- |
| The act is a PDF or PDF/A, with no active elements, made from a text document with selection and copy allowed (no scan), with no password | art. 15 c. 1 a, b, c, e |
| Signed «con firma digitale o firma elettronica qualificata esterna» | art. 15 c. 1 d |
| Structure **PAdES-BES (or PAdES Part 3) or CAdES-BES**; the signer's certificate **inside** the envelope; revocation information about it **forbidden** inside | art. 15 c. 2 |
| Several signatures are «firme multiple indipendenti» or parallel; their order is irrelevant; CAdES gives a single `.p7m` extension | art. 15 c. 2 |
| The hash function is the one of art. 4 c. 2 DPCM 22 February 2013, which delegates to AgID and meanwhile keeps CNIPA delib. 45/2009 (SHA-256; the deliberation's article to be cited in PR 6) | art. 15 c. 3 |
| Attachments are signed only where the law requires it; a compressed file is signed after compression | art. 16 c. 2 |
| The procura alle liti, original signed or image copy of a paper one, is a PDF or PDF/A with no active elements, **signed digitally by the lawyer** | art. 16 c. 3 |
| The act in the envelope is the PDF signed «secondo la struttura dell'articolo 15 comma 2»; attachments «eventualmente» signed | art. 17 c. 2 c, d |

So the core builds: **PAdES baseline B** (CMS detached, SHA-256, `signing-certificate-v2`, certificate included, no
revocation data) and **CAdES-BES** enveloping (`.p7m`), and adds a second parallel `SignerInfo` to an existing `.p7m`
rather than nesting. EU Implementing Regulation 2026/248 (replacing Decision 2015/1506; baseline profiles EN 319 122-1
and EN 319 142-1, applicable from 23 February 2027) is compatible with these structures; whether DGSIA aligns its
wording is to be watched.

### 9.2 Who does what

- **Core (local server)**: builds the structure (placeholder and byte range for PAdES, the signed attributes, the CMS)
  with pkijs/asn1js, pinned; asks for one raw signature over the signed attributes; writes the result as a new version
  (`source = signature`; for CAdES the name gains `.p7m`). The unsigned version stays, byte for byte.
- **Shell (lexcraft-app)**: talks to the token through PKCS#11 (`cryptoki`, Apache-2.0, pinned), never the page.
- **Page**: only chooses the document, the format and the certificate.

### 9.3 Smart card and token: the module

The vendor's PKCS#11 module is found among known paths (Bit4id `libbit4xpki.dylib` in the PKIManager bundle on macOS;
others to be listed in PR 6) or chosen once by the lawyer in the shell's settings.

### 9.4 The shell protocol (as `LEXCRAFT_PICK`)

- `LEXCRAFT_SIGN_LIST id=<uuid>` → `sign-list id=<uuid> cert=<base64 DER>…` or `sign-list id=<uuid> none`.
- `LEXCRAFT_SIGN id=<uuid> cert=<sha256 hex> name=<base64 document name> data=<base64 DER of the signed attributes>`
  → `sign id=<uuid> sig=<base64>` | `sign id=<uuid> cancel` | `sign id=<uuid> error=<code>`.
- The shell opens its own window (its `ui/`, a capability with one command) naming document and signer; the PIN goes
  only to `C_Login`, then `C_Logout`. Lines parsed strictly; a PIN never in a line or a log.

### 9.5 Signature with no shell

The online server and a local server started outside the app answer 503 `signature_unavailable`.

### 9.6 Remote signature: the provider is the owner's choice

Only a hash leaves the computer: the local server calls the provider directly, never through a LexCraft server. The
common standard is the Cloud Signature Consortium API (v2.2 of 6 November 2025, public:
cloudsignatureconsortium.org). Read on 14 December 2026, with no sign-up and no test credentials:

| Provider (qualified, Italian) | API for a desktop app | What the lawyer needs, and the price on the provider's page | What LexCraft needs |
| --- | --- | --- | --- |
| **InfoCert** | CSC API v1 and **v2.2**, documented in public (developers.infocert.digital, «e-Signature and e-Sealing») | A remote certificate, 3 years, **€49 + VAT**, plus €30 + VAT for the identification (SPID, video, CIE): €79 + VAT in all (infocert.it/firma-digitale/firma-remota); OTP from the MyInfoCert app, the InfoCert Sign app or SMS. Renewal «al prezzo non scontato», not stated | «application access credentials» from InfoCert (the docs say no more: contract and sandbox to be asked) |
| **Namirial** | SWS, SOAP and REST (docs.namirial.app/products/sws): an on-premise Docker image or SaaS that «must not be publicly exposed», i.e. a server between the app and Namirial; CSC declared, no public CSC endpoint found | Remote certificate, 3 years, **€59 + VAT** (namirial.it/firma-digitale/firma-remota); OTP by SMS, the Namirial OTP app or a device; identification included (SPID, CIE, CNS, video, an existing signature) | A commercial agreement and a server of its own (SaaS or ours): a LexCraft server would sit in the path, against G-621, unless Namirial gives a direct endpoint |
| **Aruba** | ARSS, proprietary, no public documentation (a tech brief on enterprise.aruba.it) | «OTP Mobile», 3 years, **€45.90 + VAT**, no shipping; «OTP Display» €48.90 + VAT + €10 shipping (pec.it/firma-digitale.aspx); OTP from the Aruba OTP app | A commercial agreement; documentation only under it |
| **Intesi Group** (Time4Mind) | Declares the CSC API, «only the hash» to its HSM (intesigroup.com/en/offer); no public developer documentation | No price found for a lawyer's remote certificate | A commercial agreement; documentation only under it |
| Poste Italiane (for comparison) | None published | Remote signature, 3 years, €45.75 VAT included, PIN + SMS OTP, through its own firmaOK! app (poste.it/prodotti/firma-digitale-remota.html) | — |

No provider publishes integrator terms, a sandbox or API prices: each needs to be asked, and the asking is the owner's.

**Proposal:** a CSC v2 client in the core, first with **InfoCert**, the only one with a public CSC v2.2 documentation;
any CSC provider (Intesi, Namirial if it opens a CSC endpoint) can follow without new code but its addresses. Remote
signing waits for the choice and the agreement; the smart card (§9.3-9.4) does not.

**How it would work** (CSC v2): the lawyer's provider credentials are typed once in the shell's window and the token
kept in the keychain, as the online account's; at each signature the shell asks the OTP in its window,
`credentials/authorize` gives the SAD, `signatures/signHash` signs the digest; the core builds PAdES or CAdES as with
the card.

## 10. Verification

### 10.1 What is checked

On the local server, on request: integrity of each `SignerInfo`; for PAdES, that the byte range covers the whole file;
the signer's certificate (QcCompliance and QSCD statements); the chain to the EU trusted list (the AgID list, cached and
refreshed daily, its own signature checked); revocation by OCSP or CRL. `signature` on a version (§1.3) is read from
the bytes at every write. The reference verifier is the Commission's DSS (Java, LGPL-2.1): not shipped in the app,
used in CI to check that ours agrees. Without the network the answer says «non verificato» for chain and revocation.

### 10.2 A `.p7m`'s content

The content of a CAdES envelope is extracted for the preview and for download, never stored separately.

## 11. Tests

- **Drafts**: a draft read back is the bytes sent; on the disk it is not; at every save the old file goes; a draft
  never appears in a mirror, a log, a refusal; a draft of another register answers 404; the hold refuses a second
  session and frees after expiry; the launch sweep makes an expired draft a version with `editor-recovered` and leaves a
  held one; a commit with the document moved makes a version on top with «Da v3».
- **Originals**: a draft on a PDF document makes the copy and never a version of the original; a second open finds the
  copy; signing the copy is refused; the original's bytes after an editing session are identical, hash for hash.
- **Export**: the PDF names the Word document's version; exporting twice adds a version.
- **The page** (lexcraft-web): the bridge with a fake engine (events in, events out); a `save` goes to the draft, an
  export to `export-pdf`; closing commits; a 503 keeps «Non salvato» and retries; no document byte in `localStorage`.
- **Signing** (core): PAdES and CAdES built around a signature from a software token (SoftHSM2 in CI) verify with an
  independent verifier (the EU DSS demo's library in CI, or OpenSSL `cms -verify` for CAdES and `pdfsig` for PAdES);
  the structure has what §9.1 requires; a refusal of the token leaves no version; the PIN appears in no line of stdout
  or stdin.
- **The shell** (lexcraft-app): the protocol lines parsed strictly (§9.4); the PIN window's capability allows one
  command; a PIN never in a log; SoftHSM2 in CI.
- **Verification**: a valid file; a file changed after signing; PAdES with bytes appended after the signature; an
  expired, a revoked and a non-qualified certificate; without the network.

## 12. Pull requests, in order

1. This design. Docs only.
2. **Spike** (no product code): WordCraft and PdfCraft web in the app's window (WKWebView on macOS, WebView2 on
   Windows): WebGPU or the WebGL2 fallback, the size and first load, typing with accents, Focus and `ui.focusRibbon`,
   `file.save` in host mode without a dialog, the export to PDF, the browser's storage after a session. Its result
   decides §3 before any product PR of the page. It needs the real window: with the orchestrator's go.
3. core: `WorkDocumentDraft`, the new columns (one migration of the local fragment), drafts, hold, commit, the sweep,
   `editing`; the copy of §5; with the tests of §11.
4. web: the editor's page linked to WordCraft and PdfCraft (bridge, saving, «Tutti i comandi…», «Salva come
   versione»); the sheet and the bar are rifinitura's (R11).
5. core: «Esporta in PDF» (§6).
6. core + shell: signing with the smart card (§9.4) — the shell's PKCS#11 and PIN window in lexcraft-app, PAdES and
   CAdES in the core.
7. core: verification (§10).
8. core + shell: remote signing, after the owner chooses the provider (§9.6).

Each with its tests and a review; an attack review on 3 (it stores client files), 4 (it runs two engines in the
app's page), 6 (it signs) and 8 (it talks to a provider).
