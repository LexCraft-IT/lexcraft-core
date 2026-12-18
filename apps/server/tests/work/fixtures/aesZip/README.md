# The encrypted zip's test archives

[PROVA] data only, nobody's. The password of all of them is `prova-cavallo-batteria-graffetta`.

| File | Written by | What it holds the reader or the writer to |
| --- | --- | --- |
| `pyzipper-aes256.zip` | pyzipper 0.4.0, `make_fixtures.py` | AES-256 (AE-2), deflated and stored, and an empty entry |
| `pyzipper-aes128.zip` | pyzipper 0.4.0 | AES-128 |
| `clear.zip` | Python's `zipfile` | a zip in clear |
| `lexcraft-aes256.zip` | LexCraft's writer, with fixed salts | the writer still writes the same bytes |

`lexcraft-aes256.zip` was opened, its MACs checked, by pyzipper 0.4.0 and by `bsdtar` 3.5.3 (libarchive 3.7.4, macOS's
own) before it was committed. If the writer changes and the bytes test fails, record it again with `AESZIP_RECORD=1`
and open it with both before committing it:

```bash
AESZIP_RECORD=1 LEXCRAFT_TEST_DB=local npx dotenv -e .env.test -- vitest run tests/work/aesZip.test.ts
bsdtar --passphrase prova-cavallo-batteria-graffetta -xvf tests/work/fixtures/aesZip/lexcraft-aes256.zip
# pyzipper: AESZipFile(path).setpassword(b'prova-cavallo-batteria-graffetta'), then read() every entry
```
