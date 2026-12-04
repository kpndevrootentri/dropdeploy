/** The Redis pub/sub channel a running build's log goes out on, to the log stream route. */
export const buildLogChannel = (deploymentId: string): string => `build:${deploymentId}`;

/**
 * A message on that channel, as JSON: `text`, logged after the first `at` characters of output
 * (see loggedChars in @/lib/build-log), the end of the build, whose final log ends after `at` characters, or a
 * worker restart that cut the build short, after which a re-run of its job logs again from 0.
 */
export type BuildLogMessage = { at: number; text: string } | { at: number; done: true } | { at: 0; restart: true };
