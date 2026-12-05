-- Salary slip PDFs / emails (payslip_deliveries), their monthly history (payslip_dispatches), and team names that are
-- unique within a department. Existing payroll and employee data is not changed.
CREATE TABLE "payslip_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"payslip_id" uuid NOT NULL,
	"payroll_run_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"period" text NOT NULL,
	"pdf_file_id" uuid,
	"pdf_status" text DEFAULT 'PENDING' NOT NULL,
	"pdf_generated_at" timestamp with time zone,
	"pdf_error" text,
	"design" jsonb,
	"email_to" text,
	"email_status" text DEFAULT 'NOT_SENT' NOT NULL,
	"email_attempts" integer DEFAULT 0 NOT NULL,
	"email_queued_at" timestamp with time zone,
	"email_sent_at" timestamp with time zone,
	"email_error" text,
	"trigger" text DEFAULT 'AUTO' NOT NULL,
	"superseded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payslip_dispatches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"period" text NOT NULL,
	"payroll_run_id" uuid,
	"trigger" text NOT NULL,
	"status" text NOT NULL,
	"generated" integer DEFAULT 0 NOT NULL,
	"queued" integer DEFAULT 0 NOT NULL,
	"failed" integer DEFAULT 0 NOT NULL,
	"message" text,
	"run_date" date NOT NULL,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "payslip_deliveries" ADD CONSTRAINT "payslip_deliveries_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payslip_deliveries" ADD CONSTRAINT "payslip_deliveries_payslip_id_payslips_id_fk" FOREIGN KEY ("payslip_id") REFERENCES "public"."payslips"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payslip_deliveries" ADD CONSTRAINT "payslip_deliveries_payroll_run_id_payroll_runs_id_fk" FOREIGN KEY ("payroll_run_id") REFERENCES "public"."payroll_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payslip_deliveries" ADD CONSTRAINT "payslip_deliveries_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payslip_deliveries" ADD CONSTRAINT "payslip_deliveries_pdf_file_id_files_id_fk" FOREIGN KEY ("pdf_file_id") REFERENCES "public"."files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payslip_dispatches" ADD CONSTRAINT "payslip_dispatches_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payslip_dispatches" ADD CONSTRAINT "payslip_dispatches_payroll_run_id_payroll_runs_id_fk" FOREIGN KEY ("payroll_run_id") REFERENCES "public"."payroll_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payslip_deliveries_current_uq" ON "payslip_deliveries" USING btree ("payslip_id") WHERE superseded_at is null;--> statement-breakpoint
CREATE INDEX "payslip_deliveries_run_idx" ON "payslip_deliveries" USING btree ("payroll_run_id");--> statement-breakpoint
CREATE INDEX "payslip_deliveries_employee_idx" ON "payslip_deliveries" USING btree ("employee_id","period");--> statement-breakpoint
CREATE INDEX "payslip_dispatches_period_idx" ON "payslip_dispatches" USING btree ("tenant_id","period","created_at");--> statement-breakpoint
CREATE INDEX "teams_department_idx" ON "teams" USING btree ("department_id");--> statement-breakpoint
-- Team names are unique per department (ignoring case and surrounding spaces). If a company already has duplicates,
-- the index is skipped (with a notice) so the migration never fails; the API refuses new duplicates either way.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM teams GROUP BY tenant_id, department_id, lower(btrim(name)) HAVING count(*) > 1
  ) THEN
    RAISE NOTICE 'Duplicate team names exist in a department; teams_department_name_uq not created. Rename them and re-run migrations.';
  ELSE
    CREATE UNIQUE INDEX IF NOT EXISTS "teams_department_name_uq" ON "teams" ("tenant_id", "department_id", lower(btrim("name")));
  END IF;
END $$;
