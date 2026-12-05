CREATE TABLE "late_deductions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"period" text NOT NULL,
	"late_date" date NOT NULL,
	"late_minutes" integer NOT NULL,
	"proposed_amount" numeric(14, 2) NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"policy" jsonb NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"decided_by_user_id" uuid,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"payroll_run_id" uuid,
	"processed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "late_warnings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"period" text NOT NULL,
	"kind" text NOT NULL,
	"late_days" integer NOT NULL,
	"late_dates" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"issued_by_user_id" uuid,
	"request_key" text,
	"email_to" text NOT NULL,
	"email_subject" text NOT NULL,
	"email_body" text NOT NULL,
	"email_status" text DEFAULT 'QUEUED' NOT NULL,
	"email_attempts" integer DEFAULT 0 NOT NULL,
	"email_error" text,
	"email_sent_at" timestamp with time zone,
	"hr_status" text DEFAULT 'OPEN' NOT NULL,
	"reviewed_by_user_id" uuid,
	"reviewed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "attendance_days" ADD COLUMN "check_in_corrected" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "attendance_days" ADD COLUMN "work_schedule_id" uuid;--> statement-breakpoint
ALTER TABLE "attendance_days" ADD COLUMN "scheduled_start" text;--> statement-breakpoint
ALTER TABLE "late_deductions" ADD CONSTRAINT "late_deductions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "late_deductions" ADD CONSTRAINT "late_deductions_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "late_deductions" ADD CONSTRAINT "late_deductions_payroll_run_id_payroll_runs_id_fk" FOREIGN KEY ("payroll_run_id") REFERENCES "public"."payroll_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "late_warnings" ADD CONSTRAINT "late_warnings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "late_warnings" ADD CONSTRAINT "late_warnings_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "late_deductions_emp_date_uq" ON "late_deductions" USING btree ("employee_id","late_date");--> statement-breakpoint
CREATE INDEX "late_deductions_period_idx" ON "late_deductions" USING btree ("tenant_id","period","status");--> statement-breakpoint
CREATE UNIQUE INDEX "late_warnings_auto_uq" ON "late_warnings" USING btree ("employee_id","period","kind") WHERE kind <> 'NOTICE';--> statement-breakpoint
CREATE UNIQUE INDEX "late_warnings_request_uq" ON "late_warnings" USING btree ("tenant_id","request_key");--> statement-breakpoint
CREATE INDEX "late_warnings_period_idx" ON "late_warnings" USING btree ("tenant_id","period");--> statement-breakpoint
-- Per company (row-level security is forced): HR gets the two late-attendance permissions, and days whose check-in
-- was set by a correction are marked, so they are not counted as late days.
DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT id FROM tenants LOOP
    PERFORM set_config('app.tenant_id', t.id::text, true);
    INSERT INTO role_permissions (tenant_id, role, permission)
    VALUES (t.id, 'HR', 'attendance.late.manage'), (t.id, 'HR', 'attendance.late.deductions')
    ON CONFLICT DO NOTHING;
    UPDATE attendance_days d SET check_in_corrected = true
    WHERE d.tenant_id = t.id AND d.check_in IS NOT NULL AND EXISTS (
      SELECT 1 FROM attendance_punches p
      WHERE p.employee_id = d.employee_id AND p.source = 'CORRECTION' AND p.type = 'IN' AND p.punched_at = d.check_in);
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;
