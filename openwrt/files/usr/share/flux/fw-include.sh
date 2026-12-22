# Sourced by fw4 on every start/reload (see /usr/share/firewall4/main.uc).
# Do NOT call `exit` here and do NOT call `config()` (fw4 forbids both in sourced includes).
# Rebuilds Flux's own `table inet flux` from committed /etc/config/flux.
if [ -x /usr/libexec/flux/fw-rules.uc ]; then
	/usr/libexec/flux/fw-rules.uc --apply || logger -t flux-fw "failed to rebuild table inet flux"
fi
