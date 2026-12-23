import { HARNESS, LEVELS, PACKAGES, prerelease, readNotes, versionOf } from "../lib/changes.mjs";

const MAX_LENGTH = 600;

export async function checkChanges(root) {
  const names = [...PACKAGES.keys()].join('" or "');
  const anyMajor = prerelease(root) !== null;
  return readNotes(root).flatMap(({ path, releases, text }) => {
    const [release, ...others] = releases;
    if (!release || others.length > 0 || !PACKAGES.has(release.name) || !LEVELS.includes(release.level)) {
      return [`${path}: it needs exactly one line "${names}" with ${LEVELS.join(", ")}; describe the other part in a second file`];
    }
    return [
      !text && `${path}: describe the change in 1-3 lines`,
      text.length > MAX_LENGTH && `${path}: ${text.length} characters, but at most ${MAX_LENGTH} are allowed`,
      release.level === "major" && !anyMajor && versionOf(root, release.name).startsWith("0.") &&
        `${path}: major would turn ${release.name} into 1.0.0. On 0.x use minor and start the text with "Breaking:"${release.name === HARNESS ? "" : "; only the user decides to leave alpha"}`,
    ].filter(Boolean);
  });
}
