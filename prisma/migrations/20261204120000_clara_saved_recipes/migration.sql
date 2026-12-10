-- Recipes saved from cooking videos shared to the Clara app: one row per
-- person per post. A new table only; nothing existing changes.
-- CreateTable
CREATE TABLE "ClaraSavedRecipe" (
    "id" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "sourceKey" TEXT NOT NULL,
    "sourceUrl" TEXT NOT NULL,
    "author" TEXT,
    "name" TEXT NOT NULL,
    "dishType" TEXT NOT NULL,
    "servings" INTEGER,
    "minutes" INTEGER,
    "ingredients" JSONB NOT NULL,
    "steps" TEXT[],
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClaraSavedRecipe_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ClaraSavedRecipe_patientId_createdAt_idx" ON "ClaraSavedRecipe"("patientId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ClaraSavedRecipe_patientId_sourceKey_key" ON "ClaraSavedRecipe"("patientId", "sourceKey");

-- AddForeignKey
ALTER TABLE "ClaraSavedRecipe" ADD CONSTRAINT "ClaraSavedRecipe_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "Patient"("id") ON DELETE CASCADE ON UPDATE CASCADE;

