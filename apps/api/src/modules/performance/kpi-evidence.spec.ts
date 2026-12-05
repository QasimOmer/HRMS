import { kpiSubmissionSchema } from '@hrms/shared';

const base = { period: '2026-11', metric: 'Sales revenue', achievedValue: 1000 };
const parse = (evidenceUrl?: string) => kpiSubmissionSchema.safeParse({ ...base, evidenceUrl });

describe('KPI evidence link', () => {
  it('is optional', () => {
    expect(parse(undefined).success).toBe(true);
    const r = parse('');
    expect(r.success && r.data.evidenceUrl).toBe(undefined);
  });

  it('accepts Google Sheets and Excel online links', () => {
    const g = parse('https://docs.google.com/spreadsheets/d/1AbC_dEf-123/edit#gid=0');
    expect(g.success && g.data.evidenceUrl).toBe('https://docs.google.com/spreadsheets/d/1AbC_dEf-123/edit#gid=0');
    expect(parse('https://onedrive.live.com/edit.aspx?resid=ABC!123&app=Excel').success).toBe(true);
  });

  it('adds https:// when the scheme is missing', () => {
    const r = parse('docs.google.com/spreadsheets/d/xyz');
    expect(r.success && r.data.evidenceUrl).toBe('https://docs.google.com/spreadsheets/d/xyz');
  });

  it('refuses links that could run script or are not web links', () => {
    for (const bad of ['javascript:alert(1)', 'data:text/html;base64,PHNjcmlwdD4=', 'file:///C:/secret.xlsx', 'ftp://example.com/a.xlsx', 'https://user:pass@example.com/x']) {
      expect(parse(bad).success).toBe(false);
    }
  });

  it('limits the length', () => {
    expect(parse(`https://example.com/${'a'.repeat(2000)}`).success).toBe(false);
  });
});
