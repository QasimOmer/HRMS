-- Optional KPI evidence link (Google Sheets / Excel online / report URL) on each KPI submission. Existing rows stay empty.
ALTER TABLE "kpi_submissions" ADD COLUMN "evidence_url" text;