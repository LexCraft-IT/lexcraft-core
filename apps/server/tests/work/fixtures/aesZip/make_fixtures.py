"""The archives in this folder that pyzipper writes, for tests/work/aesZip.test.ts. [PROVA] data only.

    python3 -m venv /tmp/pz && /tmp/pz/bin/pip install pyzipper==0.4.0
    /tmp/pz/bin/python -I make_fixtures.py .
"""
import sys, pyzipper, zipfile, hashlib, json
out = sys.argv[1]
pw = b'prova-cavallo-batteria-graffetta'
texts = {
  'LEGGIMI.txt': 'Archivio di prova [PROVA]: nessun dato vero.\nàèéìòù €\n'.encode(),
  'documenti/P-001/D-001-v1.txt': ('[PROVA] riga ripetuta\n' * 400).encode(),
  'vuoto.txt': b'',
}
# AES-256, deflated: the method LexCraft writes.
with pyzipper.AESZipFile(out + '/pyzipper-aes256.zip', 'w', compression=pyzipper.ZIP_DEFLATED, encryption=pyzipper.WZ_AES) as z:
    z.setpassword(pw); z.setencryption(pyzipper.WZ_AES, nbits=256)
    for n, d in texts.items(): z.writestr(z.zipinfo_cls(n, (2026,12,18,10,0,0)), d, compress_type=pyzipper.ZIP_DEFLATED)
    zi = z.zipinfo_cls('documenti/P-001/D-002-v1.bin', (2026,12,18,10,0,0)); zi.compress_type = pyzipper.ZIP_STORED
    z.writestr(zi, bytes(range(256)) * 8, compress_type=pyzipper.ZIP_STORED)
# AES-128, stored.
with pyzipper.AESZipFile(out + '/pyzipper-aes128.zip', 'w', compression=pyzipper.ZIP_STORED, encryption=pyzipper.WZ_AES) as z:
    z.setpassword(pw); z.setencryption(pyzipper.WZ_AES, nbits=128)
    z.writestr(z.zipinfo_cls('LEGGIMI.txt', (2026,12,18,10,0,0)), texts['LEGGIMI.txt'])
# In clear, deflated.
with zipfile.ZipFile(out + '/clear.zip', 'w', compression=zipfile.ZIP_DEFLATED) as z:
    for n, d in texts.items(): z.writestr(zipfile.ZipInfo(n, (2026,12,18,10,0,0)), d, compress_type=zipfile.ZIP_DEFLATED)
print(json.dumps({n: hashlib.sha256(d).hexdigest() for n, d in texts.items()}, indent=1))
