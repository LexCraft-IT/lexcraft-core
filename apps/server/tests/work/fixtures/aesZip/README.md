# The encrypted zip's test archives

[PROVA] data only, nobody's. The password of all of them is `prova-cavallo-batteria-graffetta`.

| File | Written by | What it holds the reader or the writer to |
| --- | --- | --- |
| `sevenzip-aes256.zip` | 7-Zip 23.01 (`7zz a -tzip -mem=AES256`) | AES-256 AE-2 as 7-Zip writes it, an entry past 4 KB |
| `bsdtar-aes256.zip` | bsdtar 3.5.3, libarchive 3.7.4 (`--options zip:encryption=aes256`) | AE-1 (CRC checked) with data descriptors |
| `pyzipper-aes256.zip` | pyzipper 0.4.0, `make_fixtures.py` | AES-256 AE-2, deflated and stored, and an empty entry |
| `pyzipper-aes128.zip` | pyzipper 0.4.0 | AES-128 |
| `clear.zip` | Python's `zipfile` | a zip in clear (refused in strict mode) |
| `lexcraft-aes256.zip` | LexCraft's writer, with fixed salts | the writer still writes the same bytes |
| `lexcraft-zip64.zip` | the same, with the Zip64 records forced | the same, and the Zip64 records |

The two `lexcraft-` archives were opened, their MACs checked, by 7-Zip 23.01 (`7zz t`), pyzipper 0.4.0 and bsdtar 3.5.3
before they were committed; 7-Zip refuses them with a wrong password. Each holds an entry of 10,000 bytes, so the
counter's second byte turns. If the writer changes and the bytes test fails, record them again and open them with the
three tools before committing them:

```bash
AESZIP_RECORD=1 LEXCRAFT_TEST_DB=local npx dotenv -e .env.test -- vitest run tests/work/aesZip.test.ts
7zz t -pprova-cavallo-batteria-graffetta tests/work/fixtures/aesZip/lexcraft-aes256.zip
bsdtar --passphrase prova-cavallo-batteria-graffetta -xvf tests/work/fixtures/aesZip/lexcraft-aes256.zip
# pyzipper: AESZipFile(path).setpassword(b'prova-cavallo-batteria-graffetta'), then read() every entry
```
