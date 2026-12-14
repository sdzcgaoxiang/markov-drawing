"""An isolated SSH/SFTP endpoint for the Windows client integration check."""
import asyncio
import json
import logging
import re
import sys
from pathlib import Path

import asyncssh

logging.basicConfig(level=logging.INFO)

root = Path(sys.argv[1])
client_key = asyncssh.generate_private_key("ssh-ed25519")
host_key = asyncssh.generate_private_key("ssh-ed25519")
client_key.write_private_key(root / "client key")
authorized_keys = {client_key.convert_to_public()}
BOOTSTRAP_PASSWORD = "bootstrap-pass-123"


class Server(asyncssh.SSHServer):
    def public_key_auth_supported(self):
        return True

    def validate_public_key(self, username, key):
        return username == "fixture" and key in authorized_keys

    def password_auth_supported(self):
        return True

    def validate_password(self, username, password):
        return username == "fixture" and password == BOOTSTRAP_PASSWORD


class FileServer(asyncssh.SFTPServer):
    def exit(self):
        # Native scp checks the subsystem exit status after the final file ACK.
        self.channel.exit(0)


async def respond(process):
    if process.command and not (process.term_type and "BASH_RC" in process.command):
        if "authorized_keys" in process.command:
            match = re.search(r"k='([^']+)'", process.command)
            if not match:
                process.stderr.write("missing public key\n")
                process.exit(1)
                return
            authorized_keys.add(asyncssh.import_public_key(match.group(1)))
            process.stdout.write("key-installed\n")
        elif "markov-key-ok" in process.command:
            process.stdout.write("markov-key-ok")
        else:
            process.stdout.write("exec-ok\n")
    else:
        process.stdout.write("session-ready\n")
        async for line in process.stdin:
            if line.strip() == "exit":
                break
            process.stdout.write("received:" + line.strip() + "\n")
    process.exit(0)


async def main():
    listener = await asyncssh.create_server(
        Server, "127.0.0.1", 0, server_host_keys=[host_key], process_factory=respond, allow_scp=True,
        sftp_factory=lambda chan: FileServer(chan, chroot=str(root)),
    )
    port = listener.get_port()
    (root / "known_hosts").write_bytes(f"[127.0.0.1]:{port} ".encode() + host_key.export_public_key())
    (root / "fixture.json").write_text(json.dumps({"port": port}))
    await listener.wait_closed()


asyncio.run(main())
