'use client';

import { PERMISSIONS as P, type Paginated } from '@hrms/shared';
import { Search } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useQueryClient } from '@tanstack/react-query';
import { DepartmentSelect } from '@/components/domain';
import { ShiftSelect, shiftHours, useShifts } from '@/components/shifts';
import { Card, PageHeader } from '@/components/ui/display';
import { Input, Select } from '@/components/ui/form';
import { DataTable, Pagination } from '@/components/ui/table';
import { api, qs } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useApi } from '@/lib/hooks';
import type { EmployeeDetail } from '../profile/page';

/**
 * Employees → Shift assignment: every active employee with their shift, changed in place. Shifts come from Settings →
 * Working hours (only active ones can be picked). A change applies from today; earlier attendance keeps its shift.
 */
export default function ShiftAssignmentPage() {
  const { can } = useAuth();
  const qc = useQueryClient();
  const manage = can(P.EMPLOYEES_MANAGE);
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [shiftFilter, setShiftFilter] = useState('');
  const [page, setPage] = useState(1);
  const [saving, setSaving] = useState<string | null>(null);
  useEffect(() => {
    const t = setTimeout(() => { setQ(search); setPage(1); }, 300);
    return () => clearTimeout(t);
  }, [search]);
  const { data: shifts } = useShifts();
  const { data, isLoading, error } = useApi<Paginated<EmployeeDetail>>(`/employees${qs({ page, pageSize: 50, search: q, departmentId, status: 'ACTIVE' })}`);
  const rows = data?.items.filter((r) => !shiftFilter || (shiftFilter === 'none' ? !r.workScheduleId : r.workScheduleId === shiftFilter));

  const change = async (emp: EmployeeDetail, workScheduleId: string) => {
    if (!workScheduleId) return toast.error('Select a shift');
    setSaving(emp.id);
    try {
      await api.put(`/employees/${emp.id}/shift`, { workScheduleId });
      toast.success(`${emp.fullName}: shift updated from today`);
      qc.invalidateQueries({ predicate: (x) => String(x.queryKey[0]).startsWith('/employees') });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(null);
    }
  };

  return (
    <>
      <PageHeader title="Shift assignment" description="Assign each employee one of the company shifts (Settings → Working hours). Attendance, check-in and payroll follow the shift in effect on each day; changing it never alters attendance already recorded." />
      <Card>
        <div className="flex flex-wrap gap-2 border-b p-3">
          <div className="relative min-w-56 flex-1">
            <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-muted-foreground" aria-hidden />
            <Input className="pl-9" placeholder="Search name, email or ID…" aria-label="Search employees" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <DepartmentSelect includeAll="All departments" aria-label="Department" className="w-auto" value={departmentId} onChange={(e) => { setDepartmentId(e.target.value); setPage(1); }} />
          <Select aria-label="Shift" className="w-auto" value={shiftFilter} onChange={(e) => setShiftFilter(e.target.value)}>
            <option value="">All shifts</option>
            <option value="none">No shift assigned</option>
            {shifts?.map((s) => <option key={s.id} value={s.id}>{s.name}{s.isActive ? '' : ' (inactive)'}</option>)}
          </Select>
        </div>
        <DataTable
          loading={isLoading}
          error={error}
          rows={rows}
          rowKey={(r) => r.id}
          empty="No employees found"
          columns={[
            { key: 'name', header: 'Employee', cell: (r) => <div><Link href={`/employees/${r.id}`} className="font-medium hover:underline">{r.fullName}</Link><p className="text-xs text-muted-foreground">{r.employeeCode} · {r.departmentName}</p></div> },
            { key: 'cur', header: 'Current shift', hideOnMobile: true, cell: (r) => { const s = shifts?.find((x) => x.id === r.workScheduleId); return s ? <span>{s.name} <span className="text-xs text-muted-foreground">{shiftHours(s)}</span></span> : <span className="text-muted-foreground">Default</span>; } },
            {
              key: 'assign',
              header: 'Assign shift',
              cell: (r) => manage ? (
                <ShiftSelect aria-label={`Shift for ${r.fullName}`} className="min-w-56" current={r.workScheduleId} disabled={saving === r.id} value={r.workScheduleId ?? ''} onChange={(e) => void change(r, e.target.value)} />
              ) : (r.shiftName ?? 'Default'),
            },
          ]}
        />
        {data && <Pagination page={page} pageSize={50} total={data.total} onPage={setPage} />}
      </Card>
    </>
  );
}
