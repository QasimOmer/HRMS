'use client';

import { AllowancesPanel } from '@/components/allowances-settings';
import { PageHeader } from '@/components/ui/display';

/** D4 – allowances: company-wide food & travel (office days only) and medical allowance per department. */
export default function AllowancesPage() {
  return (
    <>
      <PageHeader title="Allowances" description="Food and travel allowances for office days, and the monthly medical allowance per department. Payroll adds them automatically." />
      <AllowancesPanel />
    </>
  );
}
