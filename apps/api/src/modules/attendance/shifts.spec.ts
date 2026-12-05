import { shiftAssignmentSchema, workScheduleSchema } from '@hrms/shared';

describe('company shifts', () => {
  const morning = { name: 'Morning', startTime: '09:00', endTime: '17:00', breakMinutes: 60, workingDays: [1, 2, 3, 4, 5] };

  it('are active unless marked inactive', () => {
    expect(workScheduleSchema.parse(morning).isActive).toBe(true);
    expect(workScheduleSchema.parse({ ...morning, isActive: false }).isActive).toBe(false);
  });

  it('the default shift must be active', () => {
    expect(workScheduleSchema.safeParse({ ...morning, isDefault: true, isActive: false }).success).toBe(false);
    expect(workScheduleSchema.safeParse({ ...morning, isDefault: true, isActive: true }).success).toBe(true);
  });
});

describe('shift assignment', () => {
  it('requires a shift', () => {
    for (const body of [{}, { workScheduleId: '' }, { workScheduleId: null }, { workScheduleId: 'morning' }]) {
      const r = shiftAssignmentSchema.safeParse(body);
      expect(r.success).toBe(false);
      if (!r.success) expect(r.error.issues[0]?.message).toBe('Select a shift');
    }
    expect(shiftAssignmentSchema.safeParse({ workScheduleId: '11111111-1111-4111-8111-111111111111' }).success).toBe(true);
  });
});

describe('shift days (sign-out after midnight)', () => {
  const { shiftCalendar } = jest.requireActual('./attendance.service') as typeof import('./attendance.service');
  const { zonedInstant } = jest.requireActual('../../common/tz') as typeof import('../../common/tz');
  const tz = 'Asia/Karachi';
  const all = [0, 1, 2, 3, 4, 5, 6];
  const cal = (start: string, end: string, breakMinutes = 0) => shiftCalendar(() => ({ startTime: start, endTime: end, breakMinutes, workingDays: all }), tz);
  const at = (date: string, time: string) => zonedInstant(date, time, tz);

  it('3 pm–9 pm shift: signing out at 12:00 or 12:30 am belongs to the shift that started the day before', () => {
    const c = cal('15:00:00', '21:00:00');
    expect(c.dateOf(at('2026-12-01', '18:00'))).toBe('2026-12-01');
    expect(c.dateOf(at('2026-12-02', '00:00'))).toBe('2026-12-01');
    expect(c.dateOf(at('2026-12-02', '00:30'))).toBe('2026-12-01');
    // An early arrival (up to 4 hours) counts for the shift it is early for.
    expect(c.dateOf(at('2026-12-02', '10:59'))).toBe('2026-12-01');
    expect(c.dateOf(at('2026-12-02', '11:00'))).toBe('2026-12-02');
    expect(c.window('2026-12-02')).toEqual([at('2026-12-02', '11:00'), at('2026-12-03', '11:00')]);
  });

  it('night shift 10 pm–6 am: the morning sign-out belongs to the night before', () => {
    const c = cal('22:00', '06:00', 30);
    expect(c.dateOf(at('2026-12-01', '22:05'))).toBe('2026-12-01');
    expect(c.dateOf(at('2026-12-02', '06:10'))).toBe('2026-12-01');
    expect(c.dateOf(at('2026-12-02', '17:59'))).toBe('2026-12-01');
    expect(c.dateOf(at('2026-12-02', '18:00'))).toBe('2026-12-02');
  });

  it('day shift 9 am–6 pm: working late past midnight still counts for that day', () => {
    const c = cal('09:00', '18:00', 60);
    expect(c.dateOf(at('2026-12-02', '00:45'))).toBe('2026-12-01');
    expect(c.dateOf(at('2026-12-02', '05:00'))).toBe('2026-12-02');
    expect(c.dateOf(at('2026-12-02', '08:50'))).toBe('2026-12-02');
  });

  it('uses each day’s own shift when the shift changes', () => {
    const c = shiftCalendar((d) => (d <= '2026-12-01' ? { startTime: '09:00', endTime: '17:00', breakMinutes: 0, workingDays: all } : { startTime: '15:00', endTime: '21:00', breakMinutes: 0, workingDays: all }), tz);
    // Morning shift on the 1st, evening shift from the 2nd: the gap is 17:00 → 15:00 next day, so the 2nd starts at 11:00.
    expect(c.dateOf(at('2026-12-02', '10:00'))).toBe('2026-12-01');
    expect(c.dateOf(at('2026-12-02', '11:30'))).toBe('2026-12-02');
  });
});
