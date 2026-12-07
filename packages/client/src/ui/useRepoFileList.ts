import { useEffect, useState } from "react";

/**
 * The repo-relative paths of `repoPath`'s files, listed once per repo while `enabled`: undefined
 * while they load, null when disabled, unavailable or the listing failed.
 */
export function useRepoFileList(
  listRepoFiles: ((repoPath: string) => Promise<readonly string[]>) | undefined,
  repoPath: string,
  enabled: boolean,
): readonly string[] | null | undefined {
  const [listing, setListing] = useState<{
    repoPath: string;
    files: readonly string[] | null;
  } | null>(null);
  const wanted = enabled && listRepoFiles !== undefined;
  const listed = listing?.repoPath === repoPath;

  useEffect(() => {
    if (!wanted || listed || listRepoFiles === undefined) return;
    let current = true;
    listRepoFiles(repoPath).then(
      (files) => {
        if (current) setListing({ repoPath, files });
      },
      () => {
        if (current) setListing({ repoPath, files: null });
      },
    );
    return () => {
      current = false;
    };
  }, [wanted, listed, listRepoFiles, repoPath]);

  if (!wanted) return null;
  return listing?.repoPath === repoPath ? listing.files : undefined;
}
