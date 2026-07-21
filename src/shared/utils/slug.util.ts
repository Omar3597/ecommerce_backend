import crypto from "crypto";

export const slugify = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-");

export const createUniqueSlug = async (
  baseSlug: string,
  findExistingId: (slug: string) => Promise<string | undefined | null>,
  excludedId?: string,
) => {
  let nextSlug = baseSlug;

  while (true) {
    const existingId = await findExistingId(nextSlug);

    if (!existingId || existingId === excludedId) {
      return nextSlug;
    }

    const randomSuffix = crypto.randomBytes(4).toString("hex");
    nextSlug = `${baseSlug}-${randomSuffix}`;
  }
};
