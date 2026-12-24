import re
import datetime
import asyncio
from .article_suffixes import ARTICLE_ORDINAL_SOURCE, ARTICLE_ORDINAL_VALUES, ordinal_value
from .exceptions import refusal_in
from .map import NORMATTIVA, NORMATTIVA_SEARCH, BROCARDI_SEARCH
from .logging_config import log_handlers
from .config import MAX_ARTICLES_PER_REQUEST
from .treextractor import get_tree
import logging

# Case-insensitive views of the act-type tables. A handful of keys carry
# capitals ("codice del Terzo settore", "disposizioni per l'attuazione del
# Codice civile ...") while normalize_act_type lowercases every lookup, so
# without these indices those keys are unreachable — the same capital-letter
# bug that _URN_CODICI_LOWER fixes for the codici URN table. Verified: no two
# keys that collide when lowered carry different values, so nothing is lost.
_NORMATTIVA_LOWER = {_k.lower(): _v for _k, _v in NORMATTIVA.items()}
_NORMATTIVA_SEARCH_LOWER = {_k.lower(): _v for _k, _v in NORMATTIVA_SEARCH.items()}
_BROCARDI_SEARCH_LOWER = {_k.lower(): _v for _k, _v in BROCARDI_SEARCH.items()}


# Configure logging
logging.basicConfig(level=logging.INFO,
                    format='%(asctime)s %(levelname)s %(message)s',
                    handlers=log_handlers("norma.log"))

# The single-article grammar, matched AFTER the range test so "473-bis.1" is
# one article and "3-5" a range. Normattiva's own index lists every one of
# these shapes (live trees, 2026-09-19 — 156 numbers in 12 acts):
#   - an ordinal chain with an optional dotted sub-number: "2-bis",
#     "25-quinquiesdecies", "135-sex-decies", "270-bis.1", "70.1";
#   - a slash number: "314/2" … "314/28" (c.c., the repealed adozione speciale).
# The ordinal tokens are "any alphabetic word" on purpose (see
# tests/test_article_suffixes.py): the validator never enumerated the table
# and the compound spellings ("sex decies", "vicies semel") are not in it.
#   - a dot before the ordinal, or an ordinal after the dotted one: "190.1-bis",
#     "60-bis.4-bis" (d.lgs. 58/1998).
_SINGLE_ARTICLE_RE = re.compile(r'^\d+(?:\.\d+)?(?:-[a-z]+)*(?:\.\d+(?:-[a-z]+)*)?$')
# Two articles and a hyphen, one of them at least with an ordinal or a dot: "473-bis.12-473-bis.15",
# "25-bis-25-ter", "2-10-bis". Which hyphen divides them is told by the numbers, that go up:
# "171-octies-1" is one article (see `_canonicalise_article_token`).
_ARTICLE_RANGE_RE = re.compile(
    r'^(\d+(?:\.\d+)?(?:-[a-z]+)*(?:\.\d+(?:-[a-z]+)*)?)-(\d+(?:\.\d+)?(?:-[a-z]+)*(?:\.\d+(?:-[a-z]+)*)?)$', re.IGNORECASE)
_SLASH_ARTICLE_RE = re.compile(r'^\d+/\d+$')
# A suffix of the ordinal table written against its number, as Normattiva's
# URNs spell it ("~art615bis"): MERL-T's lazy ingestion sent "615bis" on
# 2026-10-07 and got a 400. Only the table's words are split off, so "5a" or
# "5bisogna" stay refused.
_JOINED_SUFFIX_RE = re.compile(
    r'(?<=\d)(?=' + ARTICLE_ORDINAL_SOURCE + r'(?![a-z]))', re.IGNORECASE)


def _canonicalise_article_token(part):
    """Spell one article the way the URN generator and the tree key expect.

    "2 bis" -> "2-bis", "270 bis.1" -> "270-bis.1", "135 sex decies" ->
    "135-sex-decies", and "171 octies 1" / "171-octies-1" -> "171-octies.1":
    a bare digit after an ordinal is a dotted sub-number — probed live,
    ~art171octies1 makes Normattiva answer Art. 1, ~art171octies.1 the real
    article. Ranges are untouched: "3-5" has no letter before its digit.
    "615bis" -> "615-bis" and "270bis.1" -> "270-bis.1": a suffix of the
    ordinal table joined to its number is split off, as a space would be.
    """
    part = re.sub(r'(?<=[0-9a-z]) *- *(?=[0-9a-z])', '-', part, flags=re.IGNORECASE)
    part = _JOINED_SUFFIX_RE.sub('-', part)
    part = re.sub(r'(?<=[0-9a-z])\s+(?=[a-z])', '-', part, flags=re.IGNORECASE)
    if _range_ends(part):
        return part
    part = re.sub(r'(?<=[a-z])[\s-]+(?=\d+$)', '.', part, flags=re.IGNORECASE)
    return part


def _range_ends(part):
    """The two ends of "473-bis.12-473-bis.15", canonical, or None. "3-5" is told elsewhere."""
    found = _ARTICLE_RANGE_RE.match(part)
    if not found or re.fullmatch(r'\d+-\d+', part):
        return None
    start, end = (end.lower() for end in found.groups())
    low, high = _article_order(start), _article_order(end)
    # The same number twice needs an ordinal or a dot at the end too: "1-bis-1" is no range.
    if low is None or high is None:  # an ordinal nobody knows: its place cannot be told, so no range
        return None
    return (start, end) if low < high and (low[0] < high[0] or not end.isdigit()) else None


def _article_order(article):
    """Where an article stands among those of its act: number, ordinal, dotted number, ordinal, dotted, ordinal; None
    for an ordinal that is none (`ordinal_value`)."""
    found = re.match(r'^(\d+)(?:\.(\d+))?((?:-[a-z]+)*)(?:\.(\d+))?((?:-[a-z]+)*)$', article)
    if not found:
        return None
    number, dotted, ordinal, sub, last = found.groups()
    first, second = ordinal_value(ordinal), ordinal_value(last)
    if first is None or second is None:
        return None
    return int(number), 0 if dotted else first, int(dotted or 0), first if dotted else 0, int(sub or 0), second


def article_input_error(error):
    """The exception for an error dict of `parse_article_input`: the index unreadable is the source
    failing (503), an empty range is not found (404), anything else (a malformed input, more
    articles than the ceiling) a 400."""
    from .exceptions import IndexUnavailableError, ResourceNotFoundError, ValidationError
    kind = error.get('kind')
    if kind == 'source':
        return IndexUnavailableError(error['error'])
    if kind == 'not_found':
        return ResourceNotFoundError(error['error'])
    return ValidationError(error['error'])


TOO_MANY_ARTICLES = (
    "La richiesta apre {count} articoli (bis, ter e simili compresi): il massimo per una "
    "richiesta è {limit}. Dividila in più ricerche di non più di {limit} articoli ciascuna."
)


def _too_many(articles):
    """The error dict when `articles` exceed the ceiling, None otherwise."""
    if len(articles) <= MAX_ARTICLES_PER_REQUEST:
        return None
    logging.warning(f"Article request refused: {len(articles)} articles, ceiling {MAX_ARTICLES_PER_REQUEST}")
    return {"error": TOO_MANY_ARTICLES.format(count=len(articles), limit=MAX_ARTICLES_PER_REQUEST),
            "kind": "too_many"}


# What a reader is told when a range (or a whole act) needs the act's index and it cannot be read.
INDEX_UNREADABLE = (
    "Non riesco a leggere ora l'indice di quest'atto, quindi non posso aprire {what}: "
    "riprova più tardi, oppure indica gli articoli uno per uno (es. «1, 2, 3»)."
)


async def parse_article_input(article_string, normurn):
    """
    Pulisce e valida la stringa degli articoli, supporta range e articoli separati da virgole.
    Supporta estensioni degli articoli (es. 1-bis, 2-ter).
    Utilizza get_tree per gestire correttamente i range con articoli aggiuntivi solo quando necessario.
    
    Arguments:
    article_string -- Stringa contenente gli articoli (es. "1, 2-bis, 3, 4-6, 7-ter")
    normurn -- URL dell'atto per estrarre la lista completa degli articoli

    An error comes back as a dict: `{"error": <Italian>, "kind": "source"}` when the act's index
    could not be read, `"not_found"` for a range with no article in the index, and no kind for a
    malformed input. The callers turn them into a 503, a 404 and a 400.
    """
    logging.info("Parsing article input string")
    logging.debug(f"Article string: {article_string}")
    logging.debug(f"Norm URN: {normurn}")

    # Se la stringa degli articoli è vuota, restituisci la lista completa
    if not article_string.strip():
        try:
            all_articles, count = await get_tree(normurn)
        except Exception as e:
            if refusal_in(e):
                raise  # it says when to ask again
            # The type only above debug: the address names the act (/fetch_norm_links passes here).
            logging.error("Failed to retrieve the act's articles: %s", type(e).__name__)
            logging.debug(f"Failed to retrieve articles from norm URN: {normurn}, Error: {str(e)}", exc_info=True)
            return {"error": INDEX_UNREADABLE.format(what="l'atto intero"), "kind": "source"}
        # get_tree answers a failure (a blocked page, a timeout) with a message and 0, not an exception.
        if not isinstance(all_articles, list) or count == 0:
            logging.error("Act index unreadable")
            logging.debug(f"Act index unreadable for {normurn}: {all_articles!r}")
            return {"error": INDEX_UNREADABLE.format(what="l'atto intero"), "kind": "source"}
        logging.info("Returning complete list of articles from norm")
        logging.debug(f"All articles retrieved: {all_articles}")
        # The tree mixes articles (dicts with `numero`) and section labels (strings): the callers
        # want article numbers only, canonical as a range gives them.
        whole = list(dict.fromkeys(_canonicalise_article_token(a['numero']).lower()
                                   for a in all_articles if isinstance(a, dict) and a.get('numero')))
        return _too_many(whole) or whole

    articles = []
    # Ranges that found no article in the index: an error only when nothing at all is found
    # (gotcha 24: a request where some articles exist keeps those and drops the rest).
    empty_ranges = []

    # Rimuovi spazi extra e dividi per virgole
    parts = article_string.strip().split(',')
    logging.debug(f"Split article string into parts: {parts}")
    # More parts than the ceiling can never be a legitimate request, and each range would scan
    # the act's index: refused before any work (an empty or repeated range adds no article).
    if len(parts) > MAX_ARTICLES_PER_REQUEST:
        return _too_many(parts)
    # The act's index, read once for every range of the request.
    tree = None

    for part in parts:
        part = part.strip()
        logging.debug(f"Processing part: {part}")

        # Converti "2 bis" in "2-bis", "135 sex decies" in "135-sex-decies",
        # "171 octies 1" in "171-octies.1" per gestire correttamente le estensioni
        part = _canonicalise_article_token(part)
        logging.debug(f"Normalized part: {part}")

        # Regex per verificare se la parte è un range (numero-numero)
        range_match = re.match(r'^(\d+)-(\d+)$', part)
        ends = None if range_match else _range_ends(part)
        if range_match or ends:
            start, end = map(int, range_match.groups()) if range_match else ends
            logging.debug(f"Found range: start={start}, end={end}")

            # Chiamata a get_tree solo in caso di range
            try:
                if tree is None:
                    tree = await get_tree(normurn)
                all_articles, count = tree
                # A failure (EUR-Lex's firewall, a timeout) comes back as a message and 0, not an
                # exception: read as a list of characters it gave no article and no error, and the
                # reader saw an empty search. Said as it is instead.
                if not isinstance(all_articles, list) or count == 0:
                    logging.error("Act index unreadable")
                    logging.debug(f"Act index unreadable for {normurn}: {all_articles!r}")
                    return {"error": INDEX_UNREADABLE.format(what=f"gli artt. {start}-{end}"), "kind": "source"}
                logging.info("Successfully retrieved article list from norm")
                logging.debug(f"All articles retrieved: {all_articles}")
                found_before = len(articles)

                # Aggiungi tutti gli articoli nel range, inclusi quelli con estensioni.
                # get_tree ora ritorna una lista mista di dict (articoli, con campo
                # "numero") e stringhe (etichette di sezioni/allegati). Estraiamo il
                # numero dal dict quando serve; stringhe non-articolo vengono saltate.
                for article in all_articles:
                    if isinstance(article, dict):
                        article_str = article.get('numero')
                    elif isinstance(article, str):
                        article_str = article
                    else:
                        continue
                    if not article_str:
                        continue
                    article_number_match = re.match(r'^(\d+)', article_str)
                    if article_number_match:
                        article_num = int(article_number_match.group(1))
                        if ends:
                            place = _article_order(_canonicalise_article_token(article_str).lower())
                            # An article whose place cannot be told is given when its number is strictly inside.
                            inside = (_article_order(start) <= place <= _article_order(end) if place
                                      else _article_order(start)[0] < article_num < _article_order(end)[0])
                        else:
                            inside = start <= article_num <= end
                        if inside:
                            logging.debug(f"Adding article from range: {article_str}")
                            articles.append(_canonicalise_article_token(article_str).lower())
                if len(articles) == found_before:
                    empty_ranges.append(f"{start} e {end}")
                # Stop as soon as the request is over the ceiling, not after every range.
                if len(set(articles)) > MAX_ARTICLES_PER_REQUEST:
                    return _too_many(list(dict.fromkeys(articles)))

            except Exception as e:
                if refusal_in(e):
                    raise  # it says when to ask again
                # The type only above debug: the address names the act (/fetch_norm_links passes here).
                logging.error("Failed to retrieve the act's articles: %s", type(e).__name__)
                logging.debug(f"Failed to retrieve articles from norm URN: {normurn}, Error: {str(e)}", exc_info=True)
                return {"error": INDEX_UNREADABLE.format(what=f"gli artt. {start}-{end}"), "kind": "source"}

        else:
            # Articolo singolo: catena di ordinali con eventuale sotto-numero
            # (1-bis, 270-bis.1, 135-sex-decies, 70.1) oppure numero con barra
            # (314/2). I suffissi sono resi minuscoli: la URN è "art2bis".
            part = part.lower()
            if _SINGLE_ARTICLE_RE.match(part) or _SLASH_ARTICLE_RE.match(part):
                logging.debug(f"Found single article: {part}")
                # Aggiungi l'articolo direttamente senza chiamare get_tree
                articles.append(part)  # Aggiungiamo l'articolo, supponendo che la validità venga gestita successivamente
            else:
                error_message = f"Formato dell'articolo non valido: «{part}»"
                logging.error("Invalid article format")
                logging.debug(error_message)
                return {"error": error_message}  # Restituisci un messaggio di errore serializzabile

    # Deduplica mantenendo l'ordine
    seen = set()
    unique_articles = []
    for article in articles:
        if article not in seen:
            seen.add(article)
            unique_articles.append(article)
        else:
            logging.debug(f"Duplicate article found and removed: {article}")
    
    if not unique_articles and empty_ranges:
        return {"error": f"Nessun articolo tra {', tra '.join(empty_ranges)} nell'indice di quest'atto.", "kind": "not_found"}

    too_many = _too_many(unique_articles)
    if too_many:
        return too_many

    logging.info("Article parsing completed successfully")
    logging.debug(f"Parsed articles (before dedup): {articles}")
    logging.debug(f"Unique articles (after dedup): {unique_articles}")
    return unique_articles

def nospazi(text):
    """
    Removes multiple spaces from a string.
    
    Arguments:
    text -- The input text string
    
    Returns:
    str -- The text with single spaces between words
    """
    logging.debug("Removing extra spaces from text")
    textout = ' '.join(text.split())
    logging.debug("Text after removing spaces: %d characters", len(textout))
    return textout

def parse_date(input_date):
    """
    Converts a date string in extended format or YYYY-MM-DD to the format YYYY-MM-DD.
    Supports month names in Italian.
    
    Arguments:
    input_date -- The input date string
    
    Returns:
    str -- The formatted date string in YYYY-MM-DD or raises ValueError if invalid
    """
    logging.debug(f"Parsing date: {input_date}")
    
    month_map = {
        "gennaio": "01", "febbraio": "02", "marzo": "03", "aprile": "04",
        "maggio": "05", "giugno": "06", "luglio": "07", "agosto": "08",
        "settembre": "09", "ottobre": "10", "novembre": "11", "dicembre": "12"
    }

    pattern = r"(\d{1,2})\s+([a-zA-Z]+)\s+(\d{4})"
    match = re.search(pattern, input_date)
    if match:
        day, month, year = match.groups()
        month = month_map.get(month.lower())
        if not month:
            logging.error("Invalid month found in date string")
            raise ValueError("Mese non valido")
        formatted_date = f"{year}-{month}-{day.zfill(2)}"
        logging.debug(f"Formatted date: {formatted_date}")
        return formatted_date
    
    try:
        datetime.datetime.strptime(input_date, "%Y-%m-%d")
        return input_date
    except ValueError:
        logging.error("Invalid date format")
        raise ValueError("Formato data non valido")

def normalize_act_type(input_type, search=False, source='normattiva'):
    """
    Normalizes the type of legislative act based on the input.
    
    Arguments:
    input_type -- The input act type string
    search -- Boolean flag to indicate if the input is for search purposes
    source -- Source dictionary to use for normalization (default: 'normattiva')
    
    Returns:
    str -- The normalized act type or the original input if not found
    """
    logging.debug(f"Normalizing act type: {input_type}, search: {search}, source: {source}")
    
    if source == 'normattiva' and search:
        act_types, act_types_lower = NORMATTIVA_SEARCH, _NORMATTIVA_SEARCH_LOWER
    else:
        act_types, act_types_lower = NORMATTIVA, _NORMATTIVA_LOWER
    if source == 'brocardi':
        if search:
            act_types, act_types_lower = BROCARDI_SEARCH, _BROCARDI_SEARCH_LOWER
        else:
            act_types, act_types_lower = {}, {}

    if input_type in {"TUE", "TFUE", "CDFUE"}:
        return input_type

    key = input_type.lower().strip()
    # The tables hold both spaced keys ("cod. civ.") and spaceless ones ("cc"),
    # and a few keys carry capitals. Literal first, then the case-insensitive
    # index, then the spaceless form: each added attempt only ever resolves
    # more names, it never changes one that already resolved.
    normalized_type = act_types.get(key)
    if normalized_type is None:
        normalized_type = act_types_lower.get(key)
    if normalized_type is None:
        normalized_type = act_types.get(key.replace(" ", ""), key)


    logging.debug(f"Normalized act type: {normalized_type}")
    return normalized_type

def estrai_numero_da_estensione(estensione):
    """
    Extracts the corresponding number from an extension (e.g., 'bis', 'tris').
    
    Arguments:
    estensione -- The input extension string
    
    Returns:
    int -- The extracted number or 0 if the extension is not found
    """
    logging.debug(f"Extracting number from extension: {estensione}")
    
    # The shared table (article_suffixes), with two old spellings it does not list: «tris», «quinques».
    number = ARTICLE_ORDINAL_VALUES.get(estensione) or {'tris': 3, 'quinques': 5}.get(estensione, 0)
    logging.debug(f"Extracted number: {number}")
    return number

def get_annex_from_urn(urn):
    """
    Extracts the annex from a URN.
    
    Arguments:
    urn -- The input URN string
    
    Returns:
    str -- The annex number if found, otherwise None
    """
    logging.debug(f"Extracting annex from URN")
    
    ann_num = re.search(r":(\d+)(!vig=|@originale)$", urn)
    if ann_num:
        annex = ann_num.group(1)
        logging.debug(f"Extracted annex: {annex}")
        return annex
    
    logging.debug("No annex found in URN")
    return None