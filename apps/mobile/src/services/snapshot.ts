import type { Snapshot } from '@unicore/shared';

/** What a remote repository returns without a session: no account and no protected data. */
export function signedOutSnapshot(): Snapshot {
  return {
    version: 1,
    session: false,
    profile: {
      id: '',
      name: '',
      email: '',
      faculty: '',
      course: '',
      group: '',
      bio: '',
      interests: [],
    },
    activities: [],
    joinedIds: [],
    savedIds: [],
  };
}
