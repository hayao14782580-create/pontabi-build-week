// Read and drain the shared URL queue written by the PontabiShare extension.
// The extension saves URLs to App Group UserDefaults; this module reads them
// on app foreground and feeds them into the import pipeline.

import { Platform, NativeModules } from 'react-native';

const APP_GROUP = 'group.com.pontabi.app';
const QUEUE_KEY = 'pontabi.shareQueue';

/**
 * Normalize a share URL for deduplication: lowercase scheme+host, strip www.,
 * strip query string and hash for instagram.com/tiktok.com hosts (tracking
 * params like igsh), remove trailing slash.
 */
export function normalizeShareUrl(raw: string): string {
  try {
    const u = new URL(raw);
    u.protocol = u.protocol.toLowerCase();
    u.hostname = u.hostname.toLowerCase().replace(/^www\./, '');
    // Strip tracking params for SNS hosts
    if (u.hostname.includes('instagram.com') || u.hostname.includes('tiktok.com')) {
      u.search = '';
      u.hash = '';
    }
    // Remove trailing slash from pathname
    u.pathname = u.pathname.replace(/\/+$/, '');
    return u.toString();
  } catch {
    // Not a valid URL — return trimmed lowercase as fallback
    return raw.trim().toLowerCase();
  }
}

/**
 * Read all queued URLs WITHOUT removing them. Returns an empty array on
 * Android, Expo Go, or if no URLs are queued.
 */
export async function peekShareQueue(): Promise<string[]> {
  if (Platform.OS !== 'ios') return [];

  try {
    const mod = NativeModules.SharedDefaults;
    if (!mod) return [];

    const json: string | null = await mod.getString(APP_GROUP, QUEUE_KEY);
    if (!json) return [];

    const urls: string[] = JSON.parse(json);
    if (!Array.isArray(urls) || urls.length === 0) return [];

    return urls;
  } catch {
    return [];
  }
}

/**
 * Remove a single URL from the share queue by its normalized form. Reads the
 * current queue, filters out any entry whose normalizeShareUrl matches, and
 * writes back. If the queue becomes empty the key is removed entirely.
 */
export async function removeShareUrl(url: string): Promise<void> {
  if (Platform.OS !== 'ios') return;

  const mod = NativeModules.SharedDefaults;
  if (!mod) return;

  const json: string | null = await mod.getString(APP_GROUP, QUEUE_KEY);
  if (!json) return;

  const existing: unknown = JSON.parse(json);
  if (!Array.isArray(existing)) return;

  const target = normalizeShareUrl(url);
  const remaining = (existing as string[]).filter(
    (u) => normalizeShareUrl(u) !== target,
  );

  if (remaining.length === 0) {
    await mod.remove(APP_GROUP, QUEUE_KEY);
  } else {
    await mod.setString(APP_GROUP, QUEUE_KEY, JSON.stringify(remaining));
  }
}
