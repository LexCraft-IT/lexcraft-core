"""The export files' names and paths (`merlt/api/export_files.py`): made by the server, read only inside the folder."""

import importlib.util
import os
from pathlib import Path

import pytest

# Loaded by path: the module needs nothing but the standard library, and importing `merlt.api` builds every router.
_SPEC = importlib.util.spec_from_file_location(
    "export_files", Path(__file__).resolve().parents[2] / "merlt" / "api" / "export_files.py"
)
export_files = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(export_files)

EXTENSIONS = frozenset({"json", "csv", "cypher"})


def test_a_new_name_has_the_servers_shape_and_is_accepted(tmp_path):
    name = export_files.new_export_name("merl_t_export", "json", with_time=True)
    assert name.startswith("merl_t_export_") and name.endswith(".json")
    assert export_files.export_path(tmp_path, name, EXTENSIONS) == tmp_path.resolve() / name
    assert export_files.new_export_name("merl_t_export", "json") != export_files.new_export_name("merl_t_export", "json")


@pytest.mark.parametrize(
    "name",
    [
        "../merl_t_export_20261214_120000_abcdef12.json",
        "..%2Fmerl_t_export_20261214_abcdef12.json",
        "sub/merl_t_export_20261214_abcdef12.json",
        "..\\merl_t_export_20261214_abcdef12.json",
        "/etc/passwd",
        "merl_t_export_20261214_abcdef12.json/..",
        "merl_t_export_20261214_abcdef12.py",
        "merl_t_export_20261214_abcdef12.json\x00.txt",
        "passwd",
        "",
        ".",
        "..",
    ],
)
def test_a_name_the_server_could_not_have_made_is_refused(tmp_path, name):
    with pytest.raises(export_files.ExportNameError):
        export_files.export_path(tmp_path, name, EXTENSIONS)
    with pytest.raises(export_files.ExportNameError):
        export_files.existing_export(tmp_path, name, EXTENSIONS)


def test_a_bad_prefix_or_extension_is_never_made():
    with pytest.raises(export_files.ExportNameError):
        export_files.new_export_name("../x", "json")
    with pytest.raises(export_files.ExportNameError):
        export_files.new_export_name("x", "j/son")


def test_an_existing_file_is_found_and_a_missing_one_is_none(tmp_path):
    name = export_files.new_export_name("citations_json", "json")
    assert export_files.existing_export(tmp_path, name, frozenset({"json"})) is None
    (tmp_path / name).write_text("[]", encoding="utf-8")
    assert export_files.existing_export(tmp_path, name, frozenset({"json"})) == tmp_path.resolve() / name


@pytest.mark.skipif(os.name == "nt", reason="symbolic links need privileges on Windows")
def test_a_symbolic_link_out_of_the_folder_is_not_served(tmp_path):
    secret = tmp_path / "secret.txt"
    secret.write_text("not an export", encoding="utf-8")
    folder = tmp_path / "exports"
    folder.mkdir()
    name = "citations_json_20261214_abcdef12.json"
    (folder / name).symlink_to(secret)
    with pytest.raises(export_files.ExportNameError):
        export_files.existing_export(folder, name, frozenset({"json"}))
    with pytest.raises(export_files.ExportNameError):
        export_files.export_path(folder, name, frozenset({"json"}))


@pytest.mark.skipif(os.name == "nt", reason="symbolic links need privileges on Windows")
def test_a_symbolic_link_inside_the_folder_is_not_served_either(tmp_path):
    target = tmp_path / "citations_json_20261214_00000000.json"
    target.write_text("[]", encoding="utf-8")
    name = "citations_json_20261214_abcdef12.json"
    (tmp_path / name).symlink_to(target)
    assert export_files.existing_export(tmp_path, name, frozenset({"json"})) is None
