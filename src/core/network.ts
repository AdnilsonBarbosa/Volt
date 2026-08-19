/**
 * Network settings: proxy, client certificate, trust store — and the cookies
 * the session has picked up.
 *
 * These shape the HTTP client rather than a single request, so they are
 * applied in Rust and take effect for everything sent afterwards.
 *
 * The proxy password is never held here. It goes to the OS credential vault on
 * its way through, and what comes back is only whether one exists — the form
 * shows a mask and sends a new value only when the user types one.
 */
import { invoke } from "@tauri-apps/api/core";

export interface ProxyConfig {
  enabled: boolean;
  /** `http://host:port`, or just `host:port`. */
  url: string;
  username: string;
  /** Only ever carries a value on its way *to* the vault. */
  password: string;
  /** Hosts that bypass the proxy. Loopback always does, whatever this says. */
  bypass: string;
  /**
   * Set when the user actually typed a new password. Without it, saving any
   * other setting would overwrite the stored one with the mask.
   */
  passwordDirty?: boolean;
}

export interface TlsConfig {
  /** PEM. May hold the private key too, in which case `clientKeyPath` is empty. */
  clientCertPath: string;
  clientKeyPath: string;
  /** Extra roots to trust, as a PEM bundle. Added to the system trust store. */
  caPath: string;
  /** Turns off the check that makes HTTPS mean anything. Off by default. */
  allowInvalidCertificates: boolean;
}

export interface NetworkConfig {
  proxy: ProxyConfig;
  tls: TlsConfig;
}

export function emptyNetworkConfig(): NetworkConfig {
  return {
    proxy: { enabled: false, url: "", username: "", password: "", bypass: "" },
    tls: {
      clientCertPath: "",
      clientKeyPath: "",
      caPath: "",
      allowInvalidCertificates: false,
    },
  };
}

/** What the settings screen needs to know but cannot see. */
export interface NetworkStatus {
  hasProxyPassword: boolean;
}

/**
 * Applies the settings and rebuilds the HTTP clients.
 *
 * Rejects with a sentence naming what was wrong — a proxy address that is not
 * one, a certificate file that is missing — and leaves the previous settings
 * running, so a typo cannot leave Fogo unable to send anything.
 */
export async function applyNetworkConfig(config: NetworkConfig): Promise<NetworkStatus> {
  return invoke<NetworkStatus>("apply_network_config", { config });
}

/** One cookie the session is holding. The value is deliberately absent. */
export interface CookieRecord {
  name: string;
  domain: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  /** Empty for a session cookie, which is the interesting distinction. */
  expires: string;
  /** Length of the value, so an oversized cookie shows without the value. */
  size: number;
}

export async function listCookies(): Promise<CookieRecord[]> {
  return invoke<CookieRecord[]>("list_cookies");
}

/** Throws away cookies — all of them, or one host's. Returns how many remain. */
export async function clearCookies(host: string | null = null): Promise<number> {
  return invoke<number>("clear_cookies", { host });
}

/**
 * Only what this build understands, each value within its own bounds.
 *
 * Settings are read back from a blob that may have been written by a newer
 * build or edited by hand, so nothing here trusts its input.
 */
export function sanitizeNetwork(input: unknown): NetworkConfig {
  const empty = emptyNetworkConfig();
  if (typeof input !== "object" || input === null) return empty;

  const raw = input as Record<string, unknown>;
  const proxy = (typeof raw.proxy === "object" && raw.proxy !== null ? raw.proxy : {}) as Record<
    string,
    unknown
  >;
  const tls = (typeof raw.tls === "object" && raw.tls !== null ? raw.tls : {}) as Record<
    string,
    unknown
  >;

  const text = (value: unknown) => (typeof value === "string" ? value : "");
  const flag = (value: unknown) => value === true;

  return {
    proxy: {
      enabled: flag(proxy.enabled),
      url: text(proxy.url),
      username: text(proxy.username),
      // Never restored from storage: the real one is in the vault.
      password: "",
      bypass: text(proxy.bypass),
    },
    tls: {
      clientCertPath: text(tls.clientCertPath),
      clientKeyPath: text(tls.clientKeyPath),
      caPath: text(tls.caPath),
      allowInvalidCertificates: flag(tls.allowInvalidCertificates),
    },
  };
}
