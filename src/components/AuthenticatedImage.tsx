import { Image } from 'expo-image';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { type ImageResizeMode, type ImageStyle, type StyleProp } from 'react-native';

import { getAccessToken, useAuth } from '../store/AuthStore';

function needsAuthHeader(url: string): boolean {
  return url.includes('/functions/v1/places-photo');
}

function contentFitFor(resizeMode: ImageResizeMode): 'cover' | 'contain' | 'fill' | 'none' | 'scale-down' {
  if (resizeMode === 'stretch') return 'fill';
  if (resizeMode === 'center') return 'none';
  if (resizeMode === 'contain') return 'contain';
  return 'cover';
}

type Props = {
  uri?: string;
  style: StyleProp<ImageStyle>;
  resizeMode?: ImageResizeMode;
  fallback: ReactNode;
};

/** Renders public storage photos and the authenticated Places proxy without an emoji flash. */
export function AuthenticatedImage({ uri, style, resizeMode = 'cover', fallback }: Props) {
  const { session } = useAuth();
  const protectedPhoto = !!uri && needsAuthHeader(uri);
  const sessionToken = session?.access_token;
  // The context token is already available in the normal signed-in/anonymous
  // session, so a newly-saved Places URL can start on its first render instead
  // of briefly taking the no-photo (emoji) branch.
  const [resolvedToken, setResolvedToken] = useState(sessionToken);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let alive = true;
    setRetry(0);
    if (!protectedPhoto) {
      setResolvedToken(undefined);
      return () => { alive = false; };
    }
    if (sessionToken) {
      setResolvedToken(sessionToken);
      return () => { alive = false; };
    }
    // Startup/offline fallback. Keep the photo area neutral while auth is
    // resolving; an emoji is reserved exclusively for a confirmed no-photo.
    getAccessToken().then((token) => {
      if (alive && token) setResolvedToken(token);
    });
    return () => { alive = false; };
  }, [uri, protectedPhoto, sessionToken]);

  const source = useMemo(() => {
    if (!uri || (protectedPhoto && !resolvedToken)) return null;
    return {
      uri,
      headers: protectedPhoto ? { Authorization: `Bearer ${resolvedToken}` } : undefined,
      // A failed authenticated request must be allowed one clean retry rather
      // than being reused as a failed cache entry.
      cacheKey: retry === 0 ? uri : `${uri}#retry-${retry}`,
    };
  }, [uri, protectedPhoto, resolvedToken, retry]);

  if (!uri) return fallback;

  return (
    <Image
      source={source}
      style={style}
      contentFit={contentFitFor(resizeMode)}
      cachePolicy="memory-disk"
      priority="high"
      transition={120}
      onError={() => {
        if (retry >= 1) return;
        if (protectedPhoto) {
          getAccessToken().then((token) => {
            if (token) setResolvedToken(token);
            setRetry(1);
          });
        } else {
          setRetry(1);
        }
      }}
    />
  );
}
