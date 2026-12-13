"""The States a judgment of the European Court of Human Rights is given against, in Italian.

A leaf module: the reader names the respondent from HUDOC's code (`hudoc.py`), and the citation
reader knows a case of the Court written without the Court's name by its respondent («Torreggiani
e altri c. Italia, …, ric. n. 43517/09»: `citation.py`). The web's twin is `STATES` in
lexcraft-web's `app/src/utils/eduCourt.ts`.
"""
from __future__ import annotations

# The members of the Council of Europe, and the State that left it in 2022, by the code HUDOC writes.
STATES: dict[str, str] = {
    "ALB": "Albania", "AND": "Andorra", "ARM": "Armenia", "AUT": "Austria", "AZE": "Azerbaigian",
    "BEL": "Belgio", "BIH": "Bosnia-Erzegovina", "BGR": "Bulgaria", "HRV": "Croazia", "CYP": "Cipro",
    "CZE": "Repubblica ceca", "DNK": "Danimarca", "EST": "Estonia", "FIN": "Finlandia", "FRA": "Francia",
    "GEO": "Georgia", "DEU": "Germania", "GRC": "Grecia", "HUN": "Ungheria", "ISL": "Islanda",
    "IRL": "Irlanda", "ITA": "Italia", "LVA": "Lettonia", "LIE": "Liechtenstein", "LTU": "Lituania",
    "LUX": "Lussemburgo", "MLT": "Malta", "MDA": "Repubblica di Moldova", "MCO": "Monaco",
    "MNE": "Montenegro", "NLD": "Paesi Bassi", "MKD": "Macedonia del Nord", "NOR": "Norvegia",
    "POL": "Polonia", "PRT": "Portogallo", "ROU": "Romania", "RUS": "Russia", "SMR": "San Marino",
    "SRB": "Serbia", "SVK": "Slovacchia", "SVN": "Slovenia", "ESP": "Spagna", "SWE": "Svezia",
    "CHE": "Svizzera", "TUR": "Turchia", "UKR": "Ucraina", "GBR": "Regno Unito",
}

#: Other names a citation gives a respondent State.
ALIASES: tuple[str, ...] = ("Moldova", "Moldavia", "Federazione russa", "Bosnia ed Erzegovina", "Cechia", "Olanda")

#: Every name a citation may write after «c.», the longest first, so that no name stops at the head of a longer one.
CITED_NAMES: tuple[str, ...] = tuple(sorted({*STATES.values(), *ALIASES}, key=lambda name: (-len(name), name)))
