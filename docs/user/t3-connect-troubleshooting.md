# Troubleshoot a remote connection

On the device you use to connect, open **Settings → Environments**, select the computer running VibeBoss, and open **Details**. Start with the first step that failed.

A relay connection needs your device to reach the relay, the relay to verify your account, the tunnel to reach the host, and VibeBoss to answer. If you connect directly over a local network or Tailscale, check the host address and whether VibeBoss is running. You can skip the relay and tunnel steps.

## The host's tunnel is offline

Wake the host and open VibeBoss. If you use the bundled command line, run `t3 connect status` on that computer. If an older installation was offline for more than a week, update it and reconnect to renew the tunnel.

## Port 7844 is blocked on the host

The tunnel uses `cloudflared` to reach Cloudflare over TCP or UDP port 7844. Other websites can still work when this port is blocked.

If you use a Tailscale exit node, check whether it allows outbound connections on that port. On a managed network, ask your administrator whether the tunnel is allowed. You can also add the computer's direct Tailscale address in **Settings → Environments**.

<a id="the-tunnel-works-but-t3-code-does-not-answer"></a>

## The tunnel works, but VibeBoss does not answer

The tunnel reached the computer, but the server did not respond on `127.0.0.1`. Wait for VibeBoss to finish starting. Check that the server port matches the tunnel and that `T3CODE_HOST` allows loopback connections. If necessary, restart the host app or run `t3 service restart` for a background service.

<a id="vibeboss-on-the-host-returned-an-error"></a>

## VibeBoss on the host returned an error

The host answered but couldn't complete the request. A full disk on the host is one cause.

1. Check that the host has free disk space.
2. Restart VibeBoss on the host (`t3 service restart` for a background service).
3. If it keeps failing, copy the diagnostics from **Details** and look for the trace ID in VibeBoss's log on the host.

<a id="the-t3-connect-address-does-not-resolve-or-answer"></a>

## The relay address does not resolve or answer

Confirm the host is online. Check the saved address, DNS settings, VPN and proxy. If the address points to a different computer, link the host again from **Settings → Sharing & access**. With the command line, run `t3 connect link` and restart the server.

<a id="this-device-cant-reach-t3-connect"></a>

## This device cannot reach the relay

If Remote Access times out, the relay itself may be slow. Wait a few minutes while VibeBoss retries.

Check your connection and complete any Wi-Fi sign-in page. Try another network. If the problem affects only one network, check whether a proxy or DNS filter is blocking the relay.

## Sign-in, account, or link problems

- Use the same account on both devices. If your session expired, sign out and sign in again.
- Check that the host allows remote access. If you just changed the link, restart the host app or service.
- If you see an approval code, verify it on a device you have already connected.
- If you reached the limit for linked computers, disconnect an unused host before linking another.

## The clock is off

The relay checks short-lived sign-in credentials. Turn on automatic date and time on both devices, then reconnect.

<a id="the-host-runs-an-older-t3-code"></a>

## The host runs an older VibeBoss

Update VibeBoss on the computer you connect to. You can get the [latest desktop release](https://github.com/AKin-lvyifang/vibeboss/releases/latest) and then reopen the app.

<a id="t3-connect-returned-an-error"></a>

## The relay returned an error

| Error                                             | What to try                                                    |
| ------------------------------------------------- | -------------------------------------------------------------- |
| `environment_link_limit_exceeded` or tunnel limit | Disconnect an unused host and restart the server.              |
| `auth_invalid` or `invalid_bearer`                | Sign in again on the host and restart the server.              |
| Expired or invalid link proof                     | Sync both clocks, update the host and restart it.              |
| HTTP 403                                          | Check device approval, your proxy and any Cloudflare error ID. |
| HTTP 408, 429 or 5xx                              | Wait a few minutes for the next automatic retry.               |

## Report a problem

If the connection still fails, use **Copy diagnostics** in the environment's **Details**. Include the first failed step, status on the host and any trace ID in a [VibeBoss issue](https://github.com/AKin-lvyifang/vibeboss/issues). Remove private addresses, pairing links, tokens and file paths before sharing.
