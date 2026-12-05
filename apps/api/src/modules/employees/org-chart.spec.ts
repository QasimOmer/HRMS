import { buildOrgChart, compareEducation, hierarchyRank, HIERARCHY_TIERS } from '@hrms/shared';

const p = (id: string, tier: string, manager: string | null = null, departmentId: string | null = 'd1') => ({ id, hierarchyTier: tier, reportingManagerId: manager, departmentId });

describe('org chart hierarchy (B5)', () => {
  it('orders tiers CEO first, then Directors', () => {
    expect(HIERARCHY_TIERS[0]).toBe('CEO');
    expect(hierarchyRank('CEO')).toBeLessThan(hierarchyRank('DIRECTOR'));
    expect(hierarchyRank('unknown')).toBe(HIERARCHY_TIERS.length);
  });

  it('puts the CEO under the company and Directors without a manager under the CEO', () => {
    const m = buildOrgChart([p('ceo', 'CEO'), p('dir', 'DIRECTOR'), p('dir2', 'DIRECTOR', null, 'd2')]);
    expect(m.get('ceo')).toEqual({ parentId: null, via: 'NONE' });
    expect(m.get('dir')).toEqual({ parentId: 'ceo', via: 'CEO' });
    expect(m.get('dir2')).toEqual({ parentId: 'ceo', via: 'CEO' });
  });

  it('follows explicit reporting managers', () => {
    const m = buildOrgChart([p('ceo', 'CEO'), p('dir', 'DIRECTOR', 'ceo'), p('dm', 'DEPARTMENT_HEAD', 'dir'), p('tl', 'TEAM_LEAD', 'dm'), p('e', 'MEMBER', 'tl')]);
    expect(m.get('dm')).toEqual({ parentId: 'dir', via: 'MANAGER' });
    expect(m.get('tl')).toEqual({ parentId: 'dm', via: 'MANAGER' });
    expect(m.get('e')).toEqual({ parentId: 'tl', via: 'MANAGER' });
  });

  it('keeps the CEO on top even if a manager was set for them', () => {
    const m = buildOrgChart([p('ceo', 'CEO', 'dir'), p('dir', 'DIRECTOR', 'ceo')]);
    expect(m.get('ceo')!.parentId).toBeNull();
    expect(m.get('dir')).toEqual({ parentId: 'ceo', via: 'MANAGER' });
  });

  it('ignores self-reporting and unknown managers', () => {
    const m = buildOrgChart([p('ceo', 'CEO'), p('a', 'MEMBER', 'a'), p('b', 'MEMBER', 'ghost')]);
    expect(m.get('a')!.parentId).toBe('ceo');
    expect(m.get('b')!.parentId).toBe('ceo');
  });

  it('breaks circular reporting at the highest-ranked person and stays finite', () => {
    const m = buildOrgChart([p('ceo', 'CEO'), p('dm', 'DEPARTMENT_HEAD', 'e'), p('tl', 'TEAM_LEAD', 'dm'), p('e', 'MEMBER', 'tl')]);
    expect(m.get('dm')).toMatchObject({ parentId: 'ceo', cycle: true });
    expect(m.get('tl')).toEqual({ parentId: 'dm', via: 'MANAGER' });
    expect(m.get('e')).toEqual({ parentId: 'tl', via: 'MANAGER' });
    // Every chain reaches the root.
    for (const id of ['dm', 'tl', 'e']) {
      let cur: string | null = id;
      let steps = 0;
      while (cur && steps++ < 10) cur = m.get(cur)!.parentId;
      expect(cur).toBeNull();
    }
  });

  it('places people without a manager under their team lead, department manager or nearest higher tier', () => {
    const people = [p('ceo', 'CEO'), p('dm', 'DEPARTMENT_HEAD'), p('tl', 'TEAM_LEAD', 'dm'), p('e1', 'MEMBER'), p('e2', 'MEMBER'), p('x', 'MEMBER', null, 'd9')];
    const m = buildOrgChart(people, { departmentHeads: { d1: 'dm' }, teamLeads: { e1: 'tl' } });
    expect(m.get('e1')).toEqual({ parentId: 'tl', via: 'TIER' });
    expect(m.get('e2')).toEqual({ parentId: 'dm', via: 'DEPARTMENT' });
    expect(m.get('dm')).toEqual({ parentId: 'ceo', via: 'CEO' });
    expect(m.get('x')).toEqual({ parentId: 'ceo', via: 'CEO' });
  });

  it('never infers a parent that would create a loop', () => {
    // The member manages the department head explicitly; the head must not be placed under them or vice versa.
    const m = buildOrgChart([p('dm', 'DEPARTMENT_HEAD', 'e'), p('e', 'MEMBER')], { departmentHeads: { d1: 'dm' } });
    expect(m.get('e')!.parentId).toBeNull();
    expect(m.get('dm')!.parentId).toBe('e');
  });

  it('works without a CEO (everyone hangs under the company)', () => {
    const m = buildOrgChart([p('dir', 'DIRECTOR'), p('e', 'MEMBER', null, 'd2')]);
    expect(m.get('dir')!.parentId).toBeNull();
    expect(m.get('e')!.parentId).toBeNull();
  });
});

describe('education ordering', () => {
  it('lists the highest, then the latest qualification first', () => {
    const rows = [
      { qualificationLevel: 'MATRIC', completionDate: '2012-05-01', startDate: '2010-01-01' },
      { qualificationLevel: 'BACHELORS', completionDate: '2018-06-01', startDate: '2014-09-01' },
      { qualificationLevel: 'MASTERS', currentlyStudying: true, completionDate: null, startDate: '2024-09-01' },
      { qualificationLevel: 'BACHELORS', completionDate: '2020-06-01', startDate: '2016-09-01' },
    ];
    expect([...rows].sort(compareEducation).map((r) => `${r.qualificationLevel}:${r.completionDate ?? 'now'}`)).toEqual(['MASTERS:now', 'BACHELORS:2020-06-01', 'BACHELORS:2018-06-01', 'MATRIC:2012-05-01']);
  });
});
