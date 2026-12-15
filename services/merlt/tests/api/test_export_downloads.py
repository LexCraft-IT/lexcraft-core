"""The two export downloads serve only a file the server named, inside its own folder (`merlt/api/export_files.py`)."""

import importlib

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from merlt.api.auth import verify_api_key

pipeline_module = importlib.import_module("merlt.api.pipeline_router")
citation_module = importlib.import_module("merlt.api.citation_router")


@pytest.fixture
def folders(tmp_path, monkeypatch):
    dataset = tmp_path / "dataset"
    citations = tmp_path / "citations"
    dataset.mkdir()
    citations.mkdir()
    (tmp_path / "secret.json").write_text('{"not": "an export"}', encoding="utf-8")
    monkeypatch.setattr(pipeline_module, "DATASET_EXPORT_DIR", dataset)
    monkeypatch.setattr(citation_module, "EXPORT_DIR", citations)
    return dataset, citations


@pytest.fixture
def client(folders):
    app = FastAPI()
    app.include_router(pipeline_module.router, prefix="/api/v1")
    app.include_router(citation_module.router, prefix="/api/v1")
    app.dependency_overrides[verify_api_key] = lambda: None
    return TestClient(app)


@pytest.mark.parametrize("prefix", ["/api/v1/pipeline/dataset/download/", "/api/v1/citations/download/"])
@pytest.mark.parametrize("name", ["..", "..%2Fsecret.json", "..%5Csecret.json", "secret.json", "%2Fetc%2Fpasswd"])
def test_a_name_the_server_did_not_make_is_never_served(client, prefix, name):
    response = client.get(prefix + name)
    assert response.status_code in (400, 404)
    assert "not an export" not in response.text


def test_a_dataset_export_is_served(client, folders):
    name = "merl_t_export_20261214_120000_abcdef12.json"
    (folders[0] / name).write_text("[]", encoding="utf-8")
    response = client.get(f"/api/v1/pipeline/dataset/download/{name}")
    assert response.status_code == 200 and response.json() == []


def test_a_citation_export_is_served_and_a_missing_one_is_404(client, folders):
    name = "citations_json_20261214_abcdef12.json"
    (folders[1] / name).write_text("{}", encoding="utf-8")
    assert client.get(f"/api/v1/citations/download/{name}").status_code == 200
    missing = client.get("/api/v1/citations/download/citations_json_20261214_00000000.json")
    assert missing.status_code == 404 and missing.json() == {"detail": "File not found"}


def test_a_new_citation_name_carries_no_text_of_the_question():
    from merlt.citation.format_kinds import CitationFormat

    name = citation_module.generate_filename("Risoluzione per inadempimento ../../x", CitationFormat.JSON, "json")
    assert name.startswith("citations_json_") and name.endswith(".json")
    assert "risoluzione" not in name.lower() and "/" not in name
