// Premium on the server, for what costs money (2026-12-10; owner: the base is free, every
// convenience is Premium). The app decides what a free member sees; this is the second line
// for the features that spend model money or write lasting rows: a photo in chat, the quick
// log, saved recipes, saving a memory and adding a cooking rule.
//
// OFF unless CLARA_PREMIUM_GATES is exactly "1". It is switched on only once the app build
// that shows a paywall for these is the one people have: before that, a free member on an
// older build would get an error where they expect the feature.

export function premiumGatesOn(env: string | undefined = process.env.CLARA_PREMIUM_GATES): boolean {
  return env === "1";
}

/** true when this caller must be refused: the gates are on and they have no Premium. */
export function needsPremium(isPremium: boolean, env: string | undefined = process.env.CLARA_PREMIUM_GATES): boolean {
  return premiumGatesOn(env) && !isPremium;
}

/** The 402 body. The app reads `error` exactly as written here (Clara APIError.premiumRequired). */
export const PREMIUM_REQUIRED = { error: "Premium required", code: "PREMIUM_REQUIRED" } as const;

/** What a tool answers the model with. */
export const NEEDS_PREMIUM_MESSAGE =
  "This is part of Clara Premium, which they do not have. Nothing was saved. Tell them so in a few plain words, once, and carry on helping with what they asked.";
