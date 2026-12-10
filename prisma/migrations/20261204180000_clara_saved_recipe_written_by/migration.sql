-- Who wrote a saved recipe: "video" (the video gave it) or "clara" (the video
-- only showed the dish). Existing rows were all written from the video.
ALTER TABLE "ClaraSavedRecipe" ADD COLUMN "writtenBy" TEXT NOT NULL DEFAULT 'video';
