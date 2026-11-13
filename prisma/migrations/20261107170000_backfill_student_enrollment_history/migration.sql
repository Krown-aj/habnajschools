ALTER TABLE "StudentPromotion" ALTER COLUMN "session" DROP NOT NULL;

INSERT INTO "StudentPromotion" (
    "id",
    "studentId",
    "fromClassId",
    "toClassId",
    "session",
    "promotedAt",
    "status",
    "remark",
    "actorId",
    "createdAt",
    "updatedAt"
)
SELECT
    'enrollment-baseline-' || student."id",
    student."id",
    COALESCE(first_movement."classId", student."classid"),
    COALESCE(first_movement."classId", student."classid"),
    admission_term."session",
    student."admissiondate",
    'ENROLLED'::"PromotionStatus",
    'Baseline class inferred from available records; original actor was not recorded.',
    NULL,
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
FROM "Student" AS student
LEFT JOIN LATERAL (
    SELECT term."session"
    FROM "Term" AS term
    WHERE student."admissiondate" >= term."start"
      AND student."admissiondate" <= term."end"
    ORDER BY term."start" DESC
    LIMIT 1
) AS admission_term ON TRUE
LEFT JOIN LATERAL (
    SELECT history."fromClassId" AS "classId"
    FROM "StudentPromotion" AS history
    WHERE history."studentId" = student."id"
    ORDER BY history."promotedAt" ASC, history."createdAt" ASC, history."id" ASC
    LIMIT 1
) AS first_movement ON TRUE
WHERE NOT EXISTS (
    SELECT 1
    FROM "StudentPromotion" AS history
    WHERE history."studentId" = student."id"
      AND history."status" = 'ENROLLED'::"PromotionStatus"
);
