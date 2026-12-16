-- Clara water: the glasses drunk each local day, and the person's daily goal.
-- A null goal means the default of 8 glasses, so existing rows need no backfill.
ALTER TABLE "Patient" ADD COLUMN "waterGoal" INTEGER;

CREATE TABLE "WaterDay" (
    "id" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "localDate" TEXT NOT NULL,
    "glasses" INTEGER NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WaterDay_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "WaterDay_patientId_localDate_key" ON "WaterDay"("patientId", "localDate");

ALTER TABLE "WaterDay" ADD CONSTRAINT "WaterDay_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "Patient"("id") ON DELETE CASCADE ON UPDATE CASCADE;
