# LexCraft core

> **Intelligent Legal Visualization and Research**

![Python](https://img.shields.io/badge/Python-3.12%2B-3776AB?logo=python&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-24-339933?logo=node.js&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![License](https://img.shields.io/badge/license-MPL--2.0-orange)

LexCraft is an advanced web application designed to research, visualize, and study legal texts from **Normattiva** and **EUR-Lex**, and the decisions of Italian and European courts. It combines a powerful async Python backend with a rich React-based frontend to transform complex regulations into interactive knowledge graphs and structured views.

«VisuaLex» is the product's old name. It stays in the technical names that cannot change without breaking something: the Python package `visualex_api` and its folder `services/visualex`, the containers, volumes and stack name `visualex`, the databases (`visualex_platform`), the repository's local folder `VisuaLexAPI`, keys already stored.

---

## Documentation

| Document | Description |
|----------|-------------|
| **[Architecture](docs/architecture.md)** | System overview, diagrams, data flow |
| **[Python API Setup](docs/backend/python_api_setup.md)** | Installation & configuration |
| **[Python API Reference](docs/backend/python_api_reference.md)** | All endpoints with payloads |
| **[Node.js Backend](docs/backend/node_backend.md)** | Platform services & Prisma schema |
| **[Frontend Setup](docs/frontend/setup.md)** | Installation & development |
| **[Component Library](docs/frontend/component_library.md)** | Reusable UI components |
| **[User Guide](docs/user_guide.md)** | An early end-user guide, superseded (history) |
| **[Setup](docs/setup.md)** | From clone to a running stack and green suites |
| **[Git workflow](docs/git-workflow.md)** | `develop` and `main`, pull requests, review, versions and releases, hotfixes |
| **[Changelog](CHANGELOG.md)** | What changed, release by release |

---

## Quick Start

```bash
git clone --recurse-submodules https://github.com/LexCraft-IT/lexcraft-core.git
cd lexcraft-core && git switch develop
./start.sh
```

The one-time setup (Docker, Node, Python, the `.env` files) is in
[docs/setup.md](docs/setup.md).

## Core Features

- **Multi-Source Search**: Unified interface for Italian Laws (Normattiva) and EU Regulations (EUR-Lex)
- **Study Mode**: Distraction-free reading environment with annotation tools
- **Case law**: decisions of the Corte di cassazione, the Corte costituzionale, the administrative courts, the Court of Justice of the EU and the European Court of Human Rights
- **PDF Export**: Generate high-quality PDFs of regulations for offline use
- **Bookmarks & Dossiers**: Organize your research with folders and collections
- **Highlights & Annotations**: Mark up articles with colors and notes

---

## Project Structure

| Path | What |
|---|---|
| `apps/web/` | submodule [lexcraft-web](https://github.com/LexCraft-IT/lexcraft-web): the React + Vite web app (`app/`) |
| `apps/mcp/` | submodule [lexcraft-mcp](https://github.com/LexCraft-IT/lexcraft-mcp): the MCP server |
| `conventions/` | submodule [lexcraft-contracts](https://github.com/LexCraft-IT/lexcraft-contracts): the convention for legal sources and the shared contract |
| `apps/server/` | Express + Prisma: accounts, dossiers, community |
| `services/visualex/` | Python API (Quart): Normattiva, EUR-Lex, case law |
| `services/merlt/` | MERL-T knowledge graph and RLCF (MPL-2.0) |
| `tools/` | archive CLI, end-to-end harness |
| `infra/` | Docker Compose stack |
| `scripts/` | data backup and restore |
| `docs/` | documentation — start from [docs/README.md](docs/README.md) |

## Releases

The product's version is `version.txt`. Releases are tags on `main`, and the
deployment host runs the latest one ([docs/deployment.md](docs/deployment.md));
day-to-day work goes to `develop` — see [docs/git-workflow.md](docs/git-workflow.md).

## Troubleshooting

- **"Playwright: no such driver"**: Run `services/visualex/.venv/bin/playwright install chromium`
- **PDF Export Fails**: Ensure Chromium is installed via Playwright
- **CORS Errors**: Check that all services are running on correct ports

---

## License

Mozilla Public License 2.0 (MPL-2.0) — see [LICENSE](LICENSE). The licence
covers the whole repository, MERL-T included.

Contributions are accepted under the Developer Certificate of Origin: each
commit carries a `Signed-off-by` line (`git commit -s`). There is no
Contributor License Agreement.

The licence covers this software only. The legal texts it retrieves come from
third parties: please respect the Terms of Service of Normattiva, EUR-Lex
and the Corte di cassazione's SentenzeWeb; the Corte costituzionale's
open data are licensed CC BY-SA 3.0 and are credited wherever they appear.

Portions of the act-resolution tables, the Akoma Ntoso parser and the Corte
costituzionale open-data reader derive from
[mcp-legal-it](https://github.com/LexCraft-IT/mcp-legal-it), by the same author,
relicensed MIT by the copyright holder; those portions keep the MIT terms.
