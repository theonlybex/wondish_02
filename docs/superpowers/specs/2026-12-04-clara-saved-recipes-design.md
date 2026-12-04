# Clara saved recipes from Instagram: design

Date: 2026-12-04. Owner request, approved in chat the same day ("i approve everything").

## What the owner asked for

1. In Instagram, tap Share on a cooking video and pick Clara.
2. Clara reads the video and keeps the whole recipe: ingredients, amounts and the cooking
   method as explained in the video ("basically all details").
3. The recipe appears in a Recipes list. Recipes is the second tab inside the Log
   window, beside the Log.
4. Recipes are sorted by dish type, so every pasta dish sits together, and so on.

## Goals

- Sharing from Instagram takes two taps and never leaves Instagram.
- A saved recipe shows its name, who posted it, ingredients with amounts, numbered steps,
  and a link back to the video.
- A recipe that contains something the person must not eat is still saved, with a warning.

## Non-goals (this cycle)

- Cooking mode for a saved recipe. Cooking mode is tied to a chat today
  (`/api/clara/conversations/[id]/cook`); a saved recipe shows its steps as text.
- Clara using saved recipes when she proposes dishes (the "stored recipes" item owed
  since 2026-11-21 stays owed).
- Links from TikTok, YouTube or anywhere other than Instagram.
- Nutrition numbers for a saved recipe.
- Editing a saved recipe.

## Anti-goals

- Clara's server never fetches anything from Instagram. Tested 2026-12-04: a home
  connection gets the caption and the video file from a public post page, but data-centre
  addresses are the ones Instagram blocks, so the reading is done on the phone.
- The video file is never stored or uploaded. It is read on the phone and deleted.

## Approaches considered

1. **Caption only.** Read the text under the video. Cheap, but misses every recipe that
   is only spoken or shown on screen. Rejected: the owner asked for what is explained in
   the video.
2. **Server downloads and transcribes the video.** Needs a new speech-to-text service
   and key, and Instagram blocks server addresses. Rejected.
3. **The phone reads the video, the server writes the recipe (chosen).** The app fetches
   the public post page, takes the caption, downloads the video, turns its speech into
   text with Apple's on-device speech recognition, takes six still frames for on-screen
   text, and sends caption + transcript + frames to the server. The server asks the model
   (Haiku, like every other Clara surface) for a structured recipe and stores it.
   No new service, no new key, and it works wherever the person's own phone can open the
   post.

## How it works

**Share.** A share extension ("Clara" in the share sheet) accepts a link or text holding
a link. An Instagram post, reel or TV link is written to a queue in the App Group
(`group.io.wondish.clara.app`) and a small card says "Saved to Clara". Any other link
gets "Clara can save Instagram videos for now." The card closes itself. The extension
does not sign in and does not use the network.

**Read.** When the app is active, signed in, and the person has agreed to the AI notice,
it takes each queued link in turn: fetch the post page, parse caption / author / video
address, download the video (at most 80 MB), take 6 frames and the transcript, delete the
video, send to the server. Speech permission is asked the first time; refused means the
recipe is built from caption and frames only.

**Write.** `POST /api/clara/recipes` checks the link, returns the existing recipe when
this person already saved that post (no second model call), otherwise asks the model for
`{ isRecipe, name, dishType, servings, minutes, ingredients[{name, amount}], steps[],
notes }`, validates and caps every field in code, and stores it.

**Show.** The Log tab gets a two-part switch: Log | Recipes. Recipes lists saved recipes
in sections by dish type, in a fixed order the server sends. Links still being read show
at the top as "Reading the video…"; ones that failed show why, with Try again and Remove.
A "Paste link" button saves a copied Instagram link without the share sheet. Tapping a
recipe opens its detail. Swipe to delete, as in the Log.

**Dish types (fixed, in this order).** Pasta, Noodles, Rice and grains, Soup and stew,
Salad, Chicken and poultry, Meat, Fish and seafood, Eggs, Vegetables,
Sandwiches and wraps, Pizza and bread, Breakfast, Dessert and baking, Snacks, Drinks,
Sauces and dips, Other. Anything the model returns outside this list becomes Other.

**Warnings.** Computed each time the list is read, from the person's current diet, with
`lib/diet-match.ts` (food-surface sync rule). One line per distinct banned ingredient:
"Has peanut butter. You are allergic to peanuts." for an allergy, otherwise
"Has bacon. Pork is not in your diet."

## Limits and cost

- Free, like the Log it sits in (owner approved the proposal).
- 20 saves a day per person (`DAILY_LIMIT`), plus the existing Clara spend guard.
- Caption capped at 6,000 characters, transcript at 12,000, 6 frames of at most
  400,000 base64 characters each. One model call per save.

## Privacy

- Sent to the server and the AI service: the link, the caption, the transcript and six
  frames of a public video. Covered by the AI notice already shown ("your messages, your
  food photos"); nothing is sent before that notice is agreed to.
- Stored: the structured recipe, the link and the poster's handle. Deleted with the
  account (cascade from Patient).

## Risks the owner should know

- Instagram's terms do not grant outside apps the right to fetch its videos. Other
  recipe apps do the same thing. If Instagram changes its page, reading breaks until the
  app is updated; the recipe then fails with "Clara couldn't read this video".
- App Store guideline 5.2.3 restricts apps that download media from other services.
  Clara never keeps or shows the video, which is the usual defence, but review may ask.
- A private account's video cannot be read (the phone fetches without the person's
  Instagram sign-in).
- Videos with music and no speech give a recipe only as good as the caption and the
  on-screen text.

## Calls made by the builder

- Recipes is free with a daily limit of 20.
- No Cook button in this cycle (see Non-goals).
- "Paste link" lives on the Recipes screen, not in the chat box.
- Speech is recognised in the phone's language.
