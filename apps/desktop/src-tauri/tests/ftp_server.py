#!/usr/bin/env python3
"""FTP / FTPS test server for the DNC integration tests (src/dnc.rs, `cargo test dnc::ftp -- --ignored`).

Usage: ftp_server.py MODE ROOT CERT_DER
  MODE      plain (FTP, no TLS) or tls (explicit FTPS, TLS required on control and data)
  ROOT      served folder
  CERT_DER  where the self-signed certificate (DER) is written (tls mode)
Account: op / secret (full rights). Prints "PORT <n>" on stdout once listening (free port).
Needs: pyftpdlib, pyopenssl (apt: python3-pyftpdlib python3-openssl).
"""
import os
import sys

from pyftpdlib.authorizers import DummyAuthorizer
from pyftpdlib.handlers import FTPHandler, TLS_FTPHandler
from pyftpdlib.servers import FTPServer

mode, root, cert_der = sys.argv[1:4]
auth = DummyAuthorizer()
auth.add_user("op", "secret", root, perm="elradfmwMT")
auth.add_anonymous(root, perm="elr")

if mode == "tls":
    from OpenSSL import crypto

    key = crypto.PKey()
    key.generate_key(crypto.TYPE_RSA, 2048)
    cert = crypto.X509()
    cert.get_subject().CN = "localhost"
    cert.set_version(2)
    cert.set_serial_number(1)
    cert.gmtime_adj_notBefore(-3600)
    cert.gmtime_adj_notAfter(24 * 3600)
    cert.set_issuer(cert.get_subject())
    cert.add_extensions([crypto.X509Extension(b"subjectAltName", False, b"IP:127.0.0.1,DNS:localhost")])
    cert.set_pubkey(key)
    cert.sign(key, "sha256")
    pem = os.path.join(os.path.dirname(cert_der) or ".", "server.pem")
    with open(pem, "wb") as f:
        f.write(crypto.dump_privatekey(crypto.FILETYPE_PEM, key))
        f.write(crypto.dump_certificate(crypto.FILETYPE_PEM, cert))
    with open(cert_der, "wb") as f:
        f.write(crypto.dump_certificate(crypto.FILETYPE_ASN1, cert))
    handler = TLS_FTPHandler
    handler.certfile = pem
    handler.tls_control_required = True
    handler.tls_data_required = True
else:
    handler = FTPHandler

handler.authorizer = auth
handler.passive_ports = None
server = FTPServer(("127.0.0.1", 0), handler)
print("PORT", server.address[1], flush=True)
server.serve_forever()
