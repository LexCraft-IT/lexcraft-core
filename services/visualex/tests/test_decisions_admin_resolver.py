"""The resolver for the administrative courts (design 2026-10-12-administrative-courts §5, D2-D3)."""
import asyncio
from datetime import date

import pytest

from visualex_api.services.decisions import giustizia_amministrativa as ga
from visualex_api.services.decisions.citation import read_decision_citation
from visualex_api.services.decisions.giustizia_amministrativa import Result
from visualex_api.services.decisions.model import parse_reference
from visualex_api.services.decisions.resolver import Resolver, SourceUnavailable
from visualex_api.tools.exceptions import NetworkError

TODAY = date(2026, 10, 12)
URL = "https://mdp.giustizia-amministrativa.it/visualizza/?nodeRef=&schema=cds&nrg=1&nomeFile=209900042_11.html&subDir=Provvedimenti"


def r(kind: str, numero=42, anno=2020, sezione="SEZIONE 6", sede="CONSIGLIO DI STATO", ecli=True) -> Result:
    return Result(kind, sede, sezione, anno, numero, "1", f"ECLI:IT:CDS:{anno}:{numero}{kind}" if ecli else None, URL)


def tr(kind: str, sede: str, **kw) -> Result:
    return r(kind, sede=sede.upper(), **kw)


class MemoryCache:
    def __init__(self):
        self.data = {}

    def get_persistent(self, name):
        cache = self

        class NS:
            async def get(self, key):
                return cache.data.get((name, key))

            async def set(self, key, value):
                cache.data[(name, key)] = value
        return NS()


class FakeAdmin:
    """The portal: what each seat lists, and a text for every document."""

    def __init__(self, by_seat=None, error=None, testo=None):
        self.by_seat, self.error = by_seat or {}, error
        self.testo = {"motivazione": "Il testo."} if testo is None else testo
        self.searches, self.texts = [], 0

    async def search(self, sede, numero, anno):
        self.searches.append(sede)
        if self.error:
            raise self.error
        return self.by_seat.get(sede, [])

    async def text(self, result):
        self.texts += 1
        return self.testo, "2020-03-04"


def resolver(admin, cache=None):
    return Resolver(None, None, cache=cache or MemoryCache(), today=lambda: TODAY, curia=object(), admin=admin)


def ref(**body):
    return parse_reference({"numero": 42, "anno": 2020, **body}, TODAY)


async def test_no_kind_named_is_the_sentenza_with_its_text():
    admin = FakeAdmin({"Consiglio di Stato": [r("OCAU"), r("SENT"), r("PINTE")]})
    outcome = await resolver(admin).resolve(ref(corte="consiglio_di_stato"))
    assert outcome.esito == "trovata"
    d = outcome.decisione
    assert d.identita.key() == "consiglio_di_stato:sent:42:2020"
    assert (d.sezione, d.tipo, d.data_deposito, d.testo) == ("VI", "sentenza", "2020-03-04", {"motivazione": "Il testo."})


async def test_a_year_without_a_sentenza_lists_what_it_holds_and_never_picks_one():
    admin = FakeAdmin({"Consiglio di Stato": [r("OCAU"), r("DCAU"), r("PINTE")]})
    outcome = await resolver(admin).resolve(ref(corte="consiglio_di_stato"))
    assert outcome.esito == "ambigua"
    assert sorted(c.identita.provvedimento for c in outcome.candidati) == ["dcau", "ocau"]  # never the parere
    assert admin.texts == 0


async def test_a_family_named_is_its_kinds_and_two_of_them_are_ambiguous():
    admin = FakeAdmin({"Consiglio di Stato": [r("OCAU"), r("OCOL"), r("SENT")]})
    outcome = await resolver(admin).resolve(ref(corte="consiglio_di_stato", tipo="ordinanza"))
    assert outcome.esito == "ambigua" and len(outcome.candidati) == 2
    outcome = await resolver(admin).resolve(ref(corte="consiglio_di_stato", provvedimento="ocol"))
    assert outcome.esito == "trovata" and outcome.decisione.identita.provvedimento == "ocol"


async def test_nothing_of_the_kind_named_is_not_found():
    admin = FakeAdmin({"Consiglio di Stato": [r("OCAU")]})
    outcome = await resolver(admin).resolve(ref(corte="consiglio_di_stato", tipo="sentenza"))
    assert (outcome.esito, outcome.motivo) == ("non_trovata", "inesistente")
    outcome = await resolver(FakeAdmin()).resolve(ref(corte="consiglio_di_stato"))
    assert outcome.esito == "non_trovata"


async def test_a_tar_named_by_its_region_searches_every_seat_and_says_which_one():
    admin = FakeAdmin({"Latina": [tr("SENT", "Latina")]})
    outcome = await resolver(admin).resolve(ref(corte="tar", regione="Lazio"))
    assert admin.searches == ["Roma", "Latina"]
    assert outcome.decisione.identita.key() == "tar:latina:sent:42:2020"
    assert {"tipo": "sede_dedotta", "sede": "Latina"} in outcome.avvisi


async def test_two_seats_of_a_region_holding_the_number_are_ambiguous():
    admin = FakeAdmin({"Roma": [tr("SENT", "Roma")], "Latina": [tr("SENT", "Latina")]})
    outcome = await resolver(admin).resolve(ref(corte="tar", regione="Lazio"))
    assert outcome.esito == "ambigua"
    assert sorted(c.identita.sede for c in outcome.candidati) == ["latina", "roma"]


async def test_a_tar_named_by_its_seat_searches_that_seat_alone_and_says_nothing():
    admin = FakeAdmin({"Roma": [tr("SENT", "Roma")]})
    outcome = await resolver(admin).resolve(ref(corte="tar", sede="roma"))
    assert admin.searches == ["Roma"] and outcome.avvisi == []


async def test_the_search_and_the_text_are_kept():
    cache = MemoryCache()
    admin = FakeAdmin({"Consiglio di Stato": [r("SENT")]})
    for _ in range(2):
        await resolver(admin, cache).resolve(ref(corte="consiglio_di_stato"))
    assert len(admin.searches) == 1 and admin.texts == 1
    assert ("decisions_found", "ga:v2:consiglio_di_stato:sent:42:2020") in cache.data


async def test_a_text_cached_from_the_former_xml_is_never_served_again():
    # `ga:v1` held texts read from the court's XML: their projection is not the page's (G-650)
    cache = MemoryCache()
    admin = FakeAdmin({"Consiglio di Stato": [r("SENT")]})
    stale = (await resolver(admin, MemoryCache()).resolve(ref(corte="consiglio_di_stato"))).decisione.to_dict()
    stale["testo"] = {"motivazione": "Il testo letto dall'XML."}
    cache.data[("decisions_found", "ga:v1:consiglio_di_stato:sent:42:2020")] = stale
    outcome = await resolver(admin, cache).resolve(ref(corte="consiglio_di_stato"))
    assert outcome.decisione.testo == {"motivazione": "Il testo."} and admin.texts == 2


async def test_a_document_without_text_is_found_with_the_notice_and_kept_a_day_only():
    # a PDF, or the court's former XML (G-650): the decision, its day and link, no text
    cache = MemoryCache()
    admin = FakeAdmin({"Consiglio di Stato": [r("SENT")]}, testo={})
    outcome = await resolver(admin, cache).resolve(ref(corte="consiglio_di_stato"))
    assert outcome.esito == "trovata" and outcome.decisione.testo == {}
    assert outcome.decisione.data_deposito == "2020-03-04" and outcome.decisione.fonte["url"] == URL
    assert {"tipo": "testo_non_disponibile"} in outcome.avvisi
    assert ("decisions_pending", "ga:v2:consiglio_di_stato:sent:42:2020") in cache.data
    assert ("decisions_found", "ga:v2:consiglio_di_stato:sent:42:2020") not in cache.data


@pytest.mark.parametrize("error", [NetworkError("down"), ga.SourceChanged("modulo"), asyncio.TimeoutError()])
async def test_a_source_that_fails_or_changed_is_unreachable_never_not_found(error):
    cache = MemoryCache()
    with pytest.raises(SourceUnavailable):
        await resolver(FakeAdmin(error=error), cache).resolve(ref(corte="consiglio_di_stato"))
    assert cache.data == {}


async def test_an_answer_for_another_seat_is_unreachable_never_labelled_as_the_one_asked():
    admin = FakeAdmin({"Roma": [tr("SENT", "Latina")]})
    with pytest.raises(SourceUnavailable):
        await resolver(admin).resolve(ref(corte="tar", sede="roma"))


async def test_a_measure_with_that_number_and_no_readable_ecli_is_unreachable_never_not_found():
    admin = FakeAdmin({"Consiglio di Stato": [r("SENT", ecli=False), r("OCAU")]})
    with pytest.raises(SourceUnavailable):
        await resolver(admin).resolve(ref(corte="consiglio_di_stato"))


@pytest.mark.parametrize("body", [{"sede": ["roma"]}, {"sede": {"x": 1}}, {"regione": "Lazio", "tipo": {}},
                                  {"regione": "Lazio", "tipo": ["sentenza"]}])
def test_a_field_of_the_wrong_type_is_an_invalid_reference_never_a_crash(body):
    from visualex_api.services.decisions.model import InvalidReference
    with pytest.raises(InvalidReference):
        parse_reference({"corte": "tar", "numero": 1, "anno": 2020, **body}, TODAY)


# --- the Adunanza plenaria numbers its own decisions (Ad. plen. 5/2018 opened the Sesta's 5/2018) ---

def plenary(numero=42) -> Result:
    """As the portal lists one: «SEZIONE P», the kind in the ECLI."""
    return r("APLE", numero=numero, sezione="SEZIONE P")


async def test_the_plenary_named_is_the_one_opened():
    admin = FakeAdmin({"Consiglio di Stato": [r("SENT"), plenary()]})
    for words in ("plenaria", "Ad. plen.", "Adunanza plenaria"):
        outcome = await resolver(admin).resolve(ref(corte="consiglio_di_stato", sezione=words))
        assert outcome.esito == "trovata"
        assert outcome.decisione.identita.key() == "consiglio_di_stato:aple:42:2020"
        assert outcome.decisione.sezione == "plenaria" and outcome.avvisi == []


@pytest.mark.parametrize("numero,anno,others", [
    (5, 2018, ("SENT",)), (9, 2017, ("SENT",)), (19, 2020, ("OCAU", "DCAU")), (10, 2020, ("OCAU",))])
async def test_from_the_words_to_the_plenary(numero, anno, others):
    """As a dossier or a card saves it: the words, `/parse_decision`'s reference, the decision."""
    reading = read_decision_citation(f"Cons. Stato, Ad. plen., n. {numero}/{anno}").to_dict()["riferimento"]
    listed = [r(kind, numero=numero, anno=anno) for kind in others] + [r("APLE", numero=numero, anno=anno, sezione="SEZIONE P")]
    outcome = await resolver(FakeAdmin({"Consiglio di Stato": listed})).resolve(parse_reference(reading, TODAY))
    assert outcome.esito == "trovata"
    assert (outcome.decisione.identita.key(), outcome.decisione.sezione) == (f"consiglio_di_stato:aple:{numero}:{anno}", "plenaria")


async def test_a_plenary_kept_before_it_had_its_section_gets_it():
    cache, admin = MemoryCache(), FakeAdmin({"Consiglio di Stato": [plenary()]})
    for _ in range(2):
        outcome = await resolver(admin, cache).resolve(ref(corte="consiglio_di_stato", provvedimento="aple"))
        assert outcome.decisione.sezione == "plenaria"
        kept = cache.data[("decisions_found", "ga:v2:consiglio_di_stato:aple:42:2020")]
        kept["attributi"].pop("sezione", None)
    assert admin.texts == 1


async def test_the_plenary_is_found_whatever_the_family_the_words_name():
    """The kind says «plenary», not sentenza or ordinanza: the words' «sent.» never hides it."""
    admin = FakeAdmin({"Consiglio di Stato": [r("SENT"), plenary()]})
    outcome = await resolver(admin).resolve(ref(corte="consiglio_di_stato", sezione="plenaria", tipo="sentenza"))
    assert outcome.decisione.identita.provvedimento == "aple"


async def test_a_plenary_that_is_not_there_is_never_another_decision():
    admin = FakeAdmin({"Consiglio di Stato": [r("SENT")]})
    outcome = await resolver(admin).resolve(ref(corte="consiglio_di_stato", sezione="plenaria"))
    assert outcome.esito == "ambigua" and [c.identita.provvedimento for c in outcome.candidati] == ["sent"]
    assert admin.texts == 0
    outcome = await resolver(FakeAdmin()).resolve(ref(corte="consiglio_di_stato", sezione="plenaria"))
    assert outcome.esito == "non_trovata"


@pytest.mark.parametrize("named", [{}, {"tipo": "sentenza"}])
async def test_a_number_both_have_is_asked_when_no_section_is_named(named):
    admin = FakeAdmin({"Consiglio di Stato": [r("SENT"), plenary()]})
    outcome = await resolver(admin).resolve(ref(corte="consiglio_di_stato", **named))
    assert outcome.esito == "ambigua"
    assert [(c.identita.provvedimento, c.sezione) for c in outcome.candidati] == [("sent", "VI"), ("aple", "plenaria")]


async def test_a_section_or_a_kind_named_opens_that_one():
    admin = FakeAdmin({"Consiglio di Stato": [r("SENT"), plenary()]})
    outcome = await resolver(admin).resolve(ref(corte="consiglio_di_stato", sezione="VI"))
    assert outcome.decisione.identita.provvedimento == "sent" and outcome.avvisi == []
    outcome = await resolver(admin).resolve(ref(corte="consiglio_di_stato", provvedimento="sent"))
    assert outcome.decisione.identita.provvedimento == "sent"


async def test_another_section_than_the_one_named_is_said():
    admin = FakeAdmin({"Consiglio di Stato": [r("SENT")]})
    outcome = await resolver(admin).resolve(ref(corte="consiglio_di_stato", sezione="V"))
    assert outcome.avvisi == [{"tipo": "sezione_diversa", "citata": "V", "effettiva": "VI"}]


@pytest.mark.parametrize("raw,section", [
    ("plenaria", "plenaria"), ("Ad. plen.", "plenaria"), ("VI", "VI"), ("vi", "VI"), ("II-quater", "II-quater"),
    ("<b>x</b>", None), ("", None), (None, None), ("XL", None)])
def test_the_section_a_reference_names(raw, section):
    assert ga.named_section(raw) == section


async def test_a_plenary_decree_is_the_plenary_s():
    """Ad. plen. 1/2023 is a decree (DCOL, «SEZIONE P»): written again as «n. 1/2023» it opened the Quarta's."""
    decree = r("DCOL", sezione="SEZIONE P")
    admin = FakeAdmin({"Consiglio di Stato": [r("SENT", sezione="SEZIONE 4"), decree]})
    outcome = await resolver(admin).resolve(ref(corte="consiglio_di_stato", sezione="plenaria"))
    assert (outcome.esito, outcome.decisione.identita.provvedimento, outcome.decisione.sezione) == ("trovata", "dcol", "plenaria")
    outcome = await resolver(admin).resolve(ref(corte="consiglio_di_stato"))  # no section, no kind: a sentenza
    assert outcome.decisione.identita.provvedimento == "sent"
    both = FakeAdmin({"Consiglio di Stato": [decree, plenary()]})
    outcome = await resolver(both).resolve(ref(corte="consiglio_di_stato", sezione="plenaria"))
    assert outcome.decisione.identita.provvedimento == "aple"


async def test_the_section_named_tells_two_of_a_kind_apart():
    """Cons. Stato, sez. VI, ord., n. 19/2020: a collegiale of the Sesta and a cautelare of the Quinta."""
    admin = FakeAdmin({"Consiglio di Stato": [r("OCOL"), r("OCAU", sezione="SEZIONE 5")]})
    outcome = await resolver(admin).resolve(ref(corte="consiglio_di_stato", sezione="VI", tipo="ordinanza"))
    assert outcome.decisione.identita.provvedimento == "ocol" and outcome.avvisi == []


async def test_the_section_s_own_measure_is_offered_beside_another_section_s():
    """Sez. VII, decr. n. 1/2023: a kind with no family (DXXX, made up), and the Quinta's decree is not it."""
    admin = FakeAdmin({"Consiglio di Stato": [r("DDEC", sezione="SEZIONE 5"), r("DXXX", sezione="SEZIONE 7")]})
    outcome = await resolver(admin).resolve(ref(corte="consiglio_di_stato", sezione="VII", tipo="decreto"))
    assert outcome.esito == "ambigua" and [c.sezione for c in outcome.candidati] == ["V", "VII"]


@pytest.mark.parametrize("kind", ["DPRE", "DCOL"])
async def test_a_president_s_and_a_collegiate_decree_are_decrees(kind):
    """«Sez. VII, decr., n. 1/2023» opens the Settima's own decree, not a choice with the Quinta's."""
    admin = FakeAdmin({"Consiglio di Stato": [r("DDEC", sezione="SEZIONE 5"), r(kind, sezione="SEZIONE 7"),
                                              r("SENT", sezione="SEZIONE 7")]})
    outcome = await resolver(admin).resolve(ref(corte="consiglio_di_stato", sezione="VII", tipo="decreto"))
    assert (outcome.esito, outcome.decisione.identita.provvedimento) == ("trovata", kind.lower())
    # no kind named is still the sentenza
    outcome = await resolver(admin).resolve(ref(corte="consiglio_di_stato", sezione="VII"))
    assert outcome.decisione.identita.provvedimento == "sent"


@pytest.mark.parametrize("dash", ["-", " – ", "—", " "])
def test_a_section_s_suffix_after_any_dash(dash):
    reading = read_decision_citation(f"TAR Lazio, Roma, sez. III{dash}quater, n. 79/2020").to_dict()
    assert reading["riferimento"]["sezione"] == "III-quater"


async def test_a_kind_named_leaves_out_the_section_s_other_kinds():
    """Sez. VI, decr., n. 12/2020: the Sesta's sentenza with that number is not offered for a decree."""
    admin = FakeAdmin({"Consiglio di Stato": [r("DDEC", sezione="SEZIONE 4"), r("DXXX"), r("SENT")]})
    outcome = await resolver(admin).resolve(ref(corte="consiglio_di_stato", sezione="VI", tipo="decreto"))
    assert [c.identita.provvedimento for c in outcome.candidati] == ["ddec", "dxxx"]
    alone = FakeAdmin({"Consiglio di Stato": [r("DXXX")]})
    outcome = await resolver(alone).resolve(ref(corte="consiglio_di_stato", sezione="VI", tipo="decreto"))
    assert outcome.esito == "ambigua"  # never «does not exist»


async def test_a_plenary_judgment_named_as_one_is_not_its_decree():
    admin = FakeAdmin({"Consiglio di Stato": [r("DCOL", sezione="SEZIONE P"), plenary()]})
    outcome = await resolver(admin).resolve(ref(corte="consiglio_di_stato", sezione="plenaria", tipo="sentenza"))
    assert outcome.decisione.identita.provvedimento == "aple"


# A portal that cannot be asked (a refusal, or the owners' switch, `config.SOURCES_OFF`): what was read stays.

async def read_then_shut(result, **body):
    """`result` read once; then the portal's list, kept a day, is over and the portal refuses us."""
    cache = MemoryCache()
    await resolver(FakeAdmin({"Consiglio di Stato": [result]}), cache).resolve(ref(corte="consiglio_di_stato", **body))
    for key in [k for k in cache.data if "ga:v1:search" in str(k)]:
        del cache.data[key]
    return resolver(FakeAdmin(error=NetworkError("403", status_code=403)), cache)


async def test_a_decision_already_read_opens_while_the_portal_is_shut():
    shut = await read_then_shut(r("SENT", numero=5042), numero=5042)
    for body in ({}, {"sezione": "VI"}, {"tipo": "sentenza"}):
        outcome = await shut.resolve(ref(corte="consiglio_di_stato", numero=5042, **body))
        assert outcome.esito == "trovata" and outcome.decisione.testo


@pytest.mark.parametrize("kind,tipo", [("OCAU", "ordinanza"), ("DDEC", "decreto")])
async def test_an_order_without_its_exact_kind_may_be_another_one(kind, tipo):
    """An ordinanza cautelare and a collegiale share a number: the copy of one is not given for the other."""
    shut = await read_then_shut(r(kind, numero=5042), numero=5042, tipo=tipo)
    for body in ({"tipo": tipo}, {"tipo": tipo, "sezione": "VI"}):
        with pytest.raises(SourceUnavailable):
            await shut.resolve(ref(corte="consiglio_di_stato", numero=5042, **body))
    exact = await shut.resolve(ref(corte="consiglio_di_stato", numero=5042, provvedimento=kind.lower()))
    assert exact.decisione.identita.provvedimento == kind.lower()


async def test_a_page_that_changed_is_said_even_with_a_copy():
    shut = await read_then_shut(r("SENT", numero=5042), numero=5042)
    shut.admin.error = ga.SourceChanged("modulo")
    with pytest.raises(SourceUnavailable):
        await shut.resolve(ref(corte="consiglio_di_stato", numero=5042))


@pytest.mark.parametrize("body", [{"sezione": "IV"}, {"tipo": "ordinanza"}, {"sezione": "plenaria"}, {"numero": 5043}])
async def test_another_decision_is_never_given_for_the_one_asked(body):
    shut = await read_then_shut(r("SENT", numero=5042), numero=5042)
    with pytest.raises(SourceUnavailable):
        await shut.resolve(ref(corte="consiglio_di_stato", **{"numero": 5042, **body}))


async def test_a_low_number_may_be_the_plenary_s_and_is_not_guessed():
    shut = await read_then_shut(r("SENT", numero=5), numero=5, sezione="VI")
    with pytest.raises(SourceUnavailable):
        await shut.resolve(ref(corte="consiglio_di_stato", numero=5))
    assert (await shut.resolve(ref(corte="consiglio_di_stato", numero=5, sezione="VI"))).esito == "trovata"
