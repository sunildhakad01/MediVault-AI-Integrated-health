import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Skeleton } from '../ui/states';
import { imageBlob } from '../../utils/files';

/**
 * A clinical image fetched with the session (consent-checked and audited as a download) into an
 * in-memory object URL, revoked when the image leaves the screen — never a direct URL.
 */
export function SecureImage({
  id,
  alt,
  variant = 'thumbnail',
  className,
}: {
  id: string;
  alt: string;
  variant?: 'thumbnail' | 'original';
  className?: string;
}) {
  const q = useQuery({
    queryKey: ['clinical-image', id, variant],
    queryFn: () => imageBlob(`/v1/clinical-images/${id}/file?variant=${variant}`) as Promise<Blob>,
    staleTime: Infinity,
  });
  const url = React.useMemo(() => (q.data ? URL.createObjectURL(q.data) : null), [q.data]);
  React.useEffect(() => () => (url ? URL.revokeObjectURL(url) : undefined), [url]);
  if (q.isError) return <p className="text-sm text-red-700">The image could not be loaded.</p>;
  if (!url) return <Skeleton lines={3} />;
  // eslint-disable-next-line @next/next/no-img-element -- an in-memory object URL of a consent-checked image; next/image cannot optimise it
  return <img src={url} alt={alt} className={className} />;
}
