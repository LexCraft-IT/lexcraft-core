<p align="center">
  <a href="https://github.com/LexCraft-IT">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/LexCraft-IT/.github/main/profile/assets/logo-scuro.svg">
      <img src="https://raw.githubusercontent.com/LexCraft-IT/.github/main/profile/assets/logo-chiaro.svg" alt="LexCraft" width="320">
    </picture>
  </a>
</p>

<h1 align="center">lexcraft-core</h1>

<p align="center">The core: sources, server and database</p>

<p align="center">
  <a href="docs/setup.md">Setup</a> ·
  <a href="docs/architecture.md">Architecture</a> ·
  <a href="CHANGELOG.md">Changelog</a> ·
  <a href="https://app.lexcraft.it">Open LexCraft</a>
</p>

**In italiano.** Questo è il nucleo di LexCraft: legge norme e decisioni dalle fonti pubbliche e tiene account, dossier e comunità. Per usare LexCraft non serve scaricarlo: apri [app.lexcraft.it](https://app.lexcraft.it) o installa [l’app](https://github.com/LexCraft-IT/lexcraft-app). Se un testo è sbagliato, [segnalalo](https://github.com/LexCraft-IT/lexcraft-core/issues/new/choose).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/LexCraft-IT/.github/main/profile/assets/lettura-scuro.webp">
  <img src="https://raw.githubusercontent.com/LexCraft-IT/.github/main/profile/assets/lettura-chiaro.webp" alt="Article 1453 of the Italian Civil Code open in LexCraft, with case law, glosses and notes in the margin">
</picture>

## What it does

- **Legislation** from Normattiva and EUR-Lex: the text in force or at a date, with recitals for EU acts.
- **Case law** of the Corte di cassazione, the Corte costituzionale, the administrative courts, the Court of Justice of the EU and the European Court of Human Rights, and the volumes of the Massimario.
- **Authorities**: decisions of the Garante privacy and of CONSOB.
- **A server** for accounts, dossiers, notes and highlights, study cards and the Forum, which is also the OAuth authorization server for MCP clients.
- **A local mode** that the [desktop app](https://github.com/LexCraft-IT/lexcraft-app) runs on the lawyer’s computer.

## Start it

The setup is written for a Mac with Apple Silicon and 16 GB or more. You need Docker with Compose v2, Node 24 with npm 11, Python 3.12 or newer, and git.

```bash
git clone --recurse-submodules https://github.com/LexCraft-IT/lexcraft-core.git
cd lexcraft-core && git switch develop
./start.sh
```

The first start prepares the checkout (settings files, packages, Chromium) and takes several minutes. Then open `http://localhost:5173`. The details are in [docs/setup.md](docs/setup.md).

## Where things are

| Path | What |
|---|---|
| [`services/visualex/`](services/visualex) | the Python API (Quart) that reads the sources |
| [`apps/server/`](apps/server) | Express and Prisma: accounts, dossiers, community, OAuth |
| `apps/web/` | submodule [lexcraft-web](https://github.com/LexCraft-IT/lexcraft-web): the interface |
| `apps/mcp/` | submodule [lexcraft-mcp](https://github.com/LexCraft-IT/lexcraft-mcp): the MCP servers |
| `conventions/` | submodule [lexcraft-contracts](https://github.com/LexCraft-IT/lexcraft-contracts): how sources are named and cited |
| [`services/merlt/`](services/merlt) | MERL-T, a research component on legal knowledge graphs, off by default |
| [`tools/`](tools) | the archive CLI, the comparison of the citation readers and the end-to-end harness |
| [`infra/`](infra), [`scripts/`](scripts) | the Compose stack; backup, restore and deployment |
| [`docs/`](docs/README.md) | the documentation |

«VisuaLex» is the product’s old name. It stays in the technical names that cannot change without breaking something, such as the Python package `visualex_api`, the containers and the databases.

## Read next

[Architecture](docs/architecture.md) · [Python API setup](docs/backend/python_api_setup.md) and [reference](docs/backend/python_api_reference.md) · [Node backend](docs/backend/node_backend.md) · [Git workflow and releases](docs/git-workflow.md) · [Deployment](docs/deployment.md) · [Security: where queries and data go](SECURITY.md)

<details>
<summary><strong>Something does not start</strong></summary>

- **«Playwright: no such driver»**: run `services/visualex/.venv/bin/playwright install chromium`.
- **PDF export fails**: check that Chromium is installed, with the command above.
- **CORS errors**: check that all services run on their expected ports.

</details>

## Contributing

Errors and ideas are welcome, in Italian or English: [open an issue](https://github.com/LexCraft-IT/lexcraft-core/issues/new/choose) or write in the [Discussions](https://github.com/LexCraft-IT/.github/discussions). Never post client data. Before writing code, read [how to contribute](https://github.com/LexCraft-IT/.github/blob/main/CONTRIBUTING.md); report a vulnerability [in private](https://github.com/LexCraft-IT/.github/blob/main/SECURITY.md). Contributions are accepted under the Developer Certificate of Origin: each commit carries a `Signed-off-by` line (`git commit -s`). There is no Contributor License Agreement.

## Licence

[Mozilla Public License 2.0](LICENSE), MERL-T included. The licence covers this software only.

The legal texts it retrieves come from third parties: please respect the Terms of Service of Normattiva, EUR-Lex and the Corte di cassazione’s SentenzeWeb. The Corte costituzionale’s open data are licensed CC BY-SA 3.0 and are credited wherever they appear.

Portions of the act-resolution tables, the Akoma Ntoso parser and the Corte costituzionale open-data reader derive from [mcp-legal-it](https://github.com/LexCraft-IT/mcp-legal-it), by the same author, relicensed MIT by the copyright holder; those portions keep the MIT terms.
