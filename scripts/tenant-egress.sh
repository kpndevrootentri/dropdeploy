#!/usr/bin/env bash
#
# Limits tenant containers' outbound traffic to DNS (UDP/TCP 53), HTTP(S)
# (TCP 80, 443) and the usual hosted-database ports: Postgres 5432 (Neon,
# Supabase session pooler), Supabase transaction pooler 6543, MySQL 3306,
# MongoDB Atlas 27015-27017 (27016 for sharded clusters) and Redis 6379.
# Everything else from the tenant network is rejected — a TCP reset or ICMP
# port-unreachable, so apps fail fast instead of hanging. That stops torrents,
# port scans, mining pools, flood tools and SMTP spam from running on the
# host's IP. SMTP stays blocked: sites send mail through an HTTPS email API.
#
# Only traffic entering from the tenant bridge is matched: Caddy runs on the
# host network and builds run on the default bridge, so neither is affected.
# The app's loopback proxy into containers never crosses the FORWARD chain.
#
# The rules live in their own chain, jumped to from DOCKER-USER right below
# the metadata DROP that harden-host.sh installs. Idempotent: each run rebuilds
# the chain, so it also picks up a recreated network's new bridge.
#
# Installed by harden-host.sh and run at boot by dropdeploy-tenant-egress.service.
#
# Usage (as root):  tenant-egress.sh            apply
#                   tenant-egress.sh --remove   delete the rules (open egress)

set -euo pipefail

NET=dropdeploy-tenants
CHAIN=DROPDEPLOY-EGRESS
RULES=(
  "-m conntrack --ctstate ESTABLISHED,RELATED -j RETURN"
  "-p udp --dport 53 -j RETURN"
  "-p tcp --dport 53 -j RETURN"
  "-p tcp -m multiport --dports 80,443 -j RETURN"
  "-p tcp -m multiport --dports 5432,6543,3306,27015:27017,6379 -j RETURN"
  "-p tcp -j REJECT --reject-with tcp-reset"
  "-j REJECT"
)

if [[ $EUID -ne 0 ]]; then
  echo "Run as root: sudo $0" >&2
  exit 1
fi

FAMILIES=(iptables)
ip6tables -L DOCKER-USER -n >/dev/null 2>&1 && FAMILIES+=(ip6tables)

if [[ ${1:-} == --remove ]]; then
  for ipt in "${FAMILIES[@]}"; do
    while $ipt -D DOCKER-USER -j "$CHAIN" 2>/dev/null; do :; done
    $ipt -F "$CHAIN" 2>/dev/null && $ipt -X "$CHAIN"
  done
  echo "Tenant egress rules removed."
  exit 0
fi

# Same options as ensureTenantNetwork() in src/services/docker/docker.service.ts,
# so the bridge exists at boot. The last inspect covers the app creating it first.
docker network inspect "$NET" >/dev/null 2>&1 \
  || docker network create -o com.docker.network.bridge.enable_icc=false "$NET" >/dev/null \
  || docker network inspect "$NET" >/dev/null

BR=$(docker network inspect -f '{{index .Options "com.docker.network.bridge.name"}}' "$NET")
[[ -n $BR ]] || BR="br-$(docker network inspect -f '{{.Id}}' "$NET" | cut -c1-12)"

for ipt in "${FAMILIES[@]}"; do
  $ipt -N "$CHAIN" 2>/dev/null || $ipt -F "$CHAIN"
  for rule in "${RULES[@]}"; do
    # shellcheck disable=SC2086 # each rule is a list of iptables arguments
    $ipt -A "$CHAIN" -i "$BR" $rule
  done
  if ! $ipt -C DOCKER-USER -j "$CHAIN" 2>/dev/null; then
    imds=169.254.169.254/32
    [[ $ipt == ip6tables ]] && imds=fd00:ec2::254/128
    pos=$(( $($ipt -S DOCKER-USER | grep -c -- "-d $imds -j DROP" || true) + 1 ))
    $ipt -I DOCKER-USER "$pos" -j "$CHAIN"
  fi
done

echo "Tenant egress limited to DNS, HTTP(S) and database ports on $BR (${FAMILIES[*]})."
