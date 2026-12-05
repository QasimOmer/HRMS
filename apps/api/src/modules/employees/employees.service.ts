import { Injectable } from '@nestjs/common';
import {
  PERMISSIONS as P,
  buildOrgChart,
  canAssignRole,
  companyEmailDomains,
  joinedLabel,
  tenureLabel,
  type EmployeeInput,
  type EmployeeUpdateInput,
  type PromotionInput,
  type SelfProfileUpdateInput,
} from '@hrms/shared';
import { and, asc, desc, eq, gte, ilike, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { currentUser, type AuthUser } from '../../common/context';
import { badRequest, conflict, forbidden } from '../../common/errors';
import { addDays, todayIn } from '../../common/tz';
import { emailInUse, inIds, like, offset, one, page, requireDelete, tenantInfo } from '../../common/util';
import { recordPurger } from '../../db/purge';
import { NotificationsService } from '../../core/notifications.service';
import { ScopeService } from '../../core/scope.service';
import { hashPassword } from '../../common/crypto';
import { DbService } from '../../db/db.service';
import {
  departments,
  employeeExperiences,
  employeeShiftAssignments,
  employeePositions,
  employees,
  levels,
  refreshTokens,
  teamMembers,
  teams,
  tenants,
  userRoles,
  users,
  workSchedules,
} from '../../db/schema';
import { AccessService } from '../auth/access.service';
import { AuthService } from '../auth/auth.service';
import { nextEmployeeCode } from '../auth/provisioning';

const manager = alias(employees, 'manager');
const teamLead = alias(employees, 'team_lead');

/** Fields hidden from anyone other than the employee and org-wide HR/Ops (F4). */
const CONFIDENTIAL = ['basicSalary', 'cnic', 'fatherCnic'] as const;

@Injectable()
export class EmployeesService {
  constructor(
    private readonly db: DbService,
    private readonly scope: ScopeService,
    private readonly auth: AuthService,
    private readonly notify: NotificationsService,
    private readonly access: AccessService,
  ) {}

  private baseSelect() {
    return this.db.tx
      .select({
        id: employees.id,
        employeeCode: employees.employeeCode,
        userId: employees.userId,
        fullName: employees.fullName,
        email: employees.email,
        cnic: employees.cnic,
        fatherName: employees.fatherName,
        fatherCnic: employees.fatherCnic,
        bloodGroup: employees.bloodGroup,
        emergencyContact: employees.emergencyContact,
        contactNo: employees.contactNo,
        dateOfBirth: employees.dateOfBirth,
        avatarFileId: employees.avatarFileId,
        departmentId: employees.departmentId,
        departmentName: departments.name,
        levelId: employees.levelId,
        levelCode: levels.code,
        levelTitle: levels.title,
        designation: employees.designation,
        reportingManagerId: employees.reportingManagerId,
        reportingManagerName: manager.fullName,
        hierarchyTier: employees.hierarchyTier,
        joiningDate: employees.joiningDate,
        exitDate: employees.exitDate,
        employmentStatus: employees.employmentStatus,
        basicSalary: employees.basicSalary,
        workScheduleId: employees.workScheduleId,
        shiftName: workSchedules.name,
        onboardingCompletedAt: employees.onboardingCompletedAt,
        medicalEligible: employees.medicalEligible,
        workArrangement: employees.workArrangement,
        hidePhone: employees.hidePhone,
        dependents: employees.dependents,
        socialLinks: employees.socialLinks,
        noExperience: employees.noExperience,
        educationSubmittedAt: employees.educationSubmittedAt,
        referencesSubmittedAt: employees.referencesSubmittedAt,
        createdAt: employees.createdAt,
      })
      .from(employees)
      .innerJoin(departments, eq(departments.id, employees.departmentId))
      .innerJoin(levels, eq(levels.id, employees.levelId))
      .leftJoin(manager, eq(manager.id, employees.reportingManagerId))
      .leftJoin(workSchedules, eq(workSchedules.id, employees.workScheduleId));
  }

  private redact<T extends Record<string, unknown>>(row: T, user: AuthUser, phonesPrivate = false): T {
    const copy: Record<string, unknown> = { ...row };
    // Number of dependents: HR / Company Admin only (not colleagues, Team Leads or the person themselves).
    if (!user.permissions.has(P.EMPLOYEES_MANAGE)) copy.dependents = null;
    if (user.employeeId === row.id || user.permissions.has(P.EMPLOYEES_READ_ALL)) return copy as T;
    for (const k of CONFIDENTIAL) if (k in copy) copy[k] = null;
    // The person chose to hide their number, or the company hides everyone's: only they and org-wide HR / admins see it.
    if (row.hidePhone || phonesPrivate) copy.contactNo = null;
    return copy as T;
  }

  /** The company turned off "Show phone numbers in the directory": colleagues see nobody's number. */
  private async phonesPrivate(): Promise<boolean> {
    return (await tenantInfo(this.db.tx)).settings.directoryShowPhone === false;
  }

  async list(q: { page: number; pageSize: number; search?: string; departmentId?: string; status?: string }) {
    const user = currentUser();
    const visible = await this.scope.visibleEmployeeIds(P.EMPLOYEES_READ_ALL, P.EMPLOYEES_READ_TEAM);
    const conds: SQL[] = [];
    if (visible) conds.push(inIds(employees.id, visible));
    if (q.search) conds.push(or(ilike(employees.fullName, like(q.search)), ilike(employees.email, like(q.search)), ilike(employees.employeeCode, like(q.search)))!);
    if (q.departmentId) conds.push(eq(employees.departmentId, q.departmentId));
    if (q.status) conds.push(eq(employees.employmentStatus, q.status as 'ACTIVE'));
    const where = conds.length ? and(...conds) : undefined;
    const rows = await this.baseSelect().where(where).orderBy(sql`${employees.employmentStatus} <> 'ACTIVE'`, asc(employees.fullName)).limit(q.pageSize).offset(offset(q));
    const [{ n }] = (await this.db.tx.select({ n: sql<number>`count(*)::int` }).from(employees).where(where)) as [{ n: number }];
    const phonesPrivate = await this.phonesPrivate();
    return page(rows.map((r) => this.redact(r, user, phonesPrivate)), n, q);
  }

  async get(id: string) {
    await this.scope.assertCanView(id, P.EMPLOYEES_READ_ALL, P.EMPLOYEES_READ_TEAM);
    const row = one(await this.baseSelect().where(eq(employees.id, id)), 'Employee');
    const [team] = await this.db.tx
      .select({ teamId: teams.id, teamName: teams.name, leadEmployeeId: teams.leadEmployeeId, leadName: teamLead.fullName, role: sql<'MEMBER' | 'LEAD'>`'MEMBER'` })
      .from(teamMembers)
      .innerJoin(teams, eq(teams.id, teamMembers.teamId))
      .innerJoin(teamLead, eq(teamLead.id, teams.leadEmployeeId))
      .where(eq(teamMembers.employeeId, id));
    // Team Leads aren't members of the team they lead: show the team(s) they lead instead.
    const led = await this.db.tx.select({ teamId: teams.id, teamName: teams.name }).from(teams).where(and(eq(teams.leadEmployeeId, id), eq(teams.isActive, true))).orderBy(asc(teams.name));
    const roles = row.userId
      ? (await this.db.tx.select({ role: userRoles.role }).from(userRoles).where(eq(userRoles.userId, row.userId))).map((r) => r.role)
      : [];
    const [account] = row.userId ? await this.db.tx.select({ status: users.status }).from(users).where(eq(users.id, row.userId)) : [];
    const [{ n: promotions }] = (await this.db.tx
      .select({ n: sql<number>`count(*)::int` })
      .from(employeePositions)
      .where(and(eq(employeePositions.employeeId, id), eq(employeePositions.changeType, 'PROMOTED')))) as [{ n: number }];
    const [shift] = row.workScheduleId
      ? await this.db.tx.select({ id: workSchedules.id, name: workSchedules.name, startTime: workSchedules.startTime, endTime: workSchedules.endTime, isActive: workSchedules.isActive }).from(workSchedules).where(eq(workSchedules.id, row.workScheduleId))
      : [];
    return { ...this.redact(row, currentUser(), await this.phonesPrivate()), shift: shift ?? null, team: team ?? null, ledTeams: led, roles, accountStatus: account?.status ?? null, hasPromotions: promotions > 0, tenure: tenureLabel(row.joiningDate) };
  }

  /* ---------------- Shift assignment ---------------- */

  /** A shift that can be assigned: one of this company's shifts (work schedules) and active. */
  private async activeShift(id: string) {
    const [ws] = await this.db.tx.select({ id: workSchedules.id, isActive: workSchedules.isActive }).from(workSchedules).where(eq(workSchedules.id, id));
    if (!ws) throw badRequest('Select one of the company shifts', 'SHIFT_NOT_FOUND');
    if (!ws.isActive) throw badRequest('This shift is inactive. Select an active shift.', 'SHIFT_INACTIVE');
    return ws.id;
  }

  /** Without a choice (imports, API clients), new employees get the company default shift. */
  private async defaultShift() {
    const [ws] = await this.db.tx.select({ id: workSchedules.id }).from(workSchedules).where(and(eq(workSchedules.isDefault, true), eq(workSchedules.isActive, true))).limit(1);
    return ws?.id ?? null;
  }

  /**
   * Records a shift change in the history, effective today (or the joining date for someone who hasn't joined yet).
   * Days before that keep their shift: attendance already recorded is not touched.
   */
  private async recordShift(emp: { id: string; joiningDate: string }, workScheduleId: string) {
    const tx = this.db.tx;
    const actor = currentUser();
    const today = todayIn((await tenantInfo(tx)).timezone);
    const effectiveFrom = emp.joiningDate > today ? emp.joiningDate : today;
    await tx
      .insert(employeeShiftAssignments)
      .values({ tenantId: actor.tenantId, employeeId: emp.id, workScheduleId, effectiveFrom, assignedByUserId: actor.userId })
      .onConflictDoUpdate({ target: [employeeShiftAssignments.employeeId, employeeShiftAssignments.effectiveFrom], set: { workScheduleId, assignedByUserId: actor.userId, createdAt: new Date() } });
    return effectiveFrom;
  }

  /** Shift Assignment: HR/Admin sets or changes an employee's shift. */
  async assignShift(id: string, workScheduleId: string) {
    const tx = this.db.tx;
    const cur = one(await tx.select().from(employees).where(eq(employees.id, id)), 'Employee');
    await this.activeShift(workScheduleId);
    if (cur.workScheduleId === workScheduleId) return { employeeId: id, workScheduleId, changed: false };
    await tx.update(employees).set({ workScheduleId }).where(eq(employees.id, id));
    const effectiveFrom = await this.recordShift(cur, workScheduleId);
    return { employeeId: id, workScheduleId, effectiveFrom, changed: true };
  }

  /** The employee's shift history, newest first (who changed it and from when). */
  async shiftHistory(id: string) {
    await this.scope.assertCanView(id, P.EMPLOYEES_READ_ALL, P.EMPLOYEES_READ_TEAM);
    const assignedBy = alias(employees, 'assigned_by');
    return this.db.tx
      .select({
        id: employeeShiftAssignments.id,
        effectiveFrom: employeeShiftAssignments.effectiveFrom,
        workScheduleId: employeeShiftAssignments.workScheduleId,
        shiftName: workSchedules.name,
        startTime: workSchedules.startTime,
        endTime: workSchedules.endTime,
        assignedBy: assignedBy.fullName,
        createdAt: employeeShiftAssignments.createdAt,
      })
      .from(employeeShiftAssignments)
      .leftJoin(workSchedules, eq(workSchedules.id, employeeShiftAssignments.workScheduleId))
      .leftJoin(users, eq(users.id, employeeShiftAssignments.assignedByUserId))
      .leftJoin(assignedBy, eq(assignedBy.id, users.employeeId))
      .where(eq(employeeShiftAssignments.employeeId, id))
      .orderBy(desc(employeeShiftAssignments.effectiveFrom));
  }

  private async validatePlacement(departmentId: string, levelId: string) {
    const tx = this.db.tx;
    const dept = one(await tx.select().from(departments).where(eq(departments.id, departmentId)), 'Department');
    if (!dept.isActive) throw badRequest('Department is inactive');
    const level = one(await tx.select().from(levels).where(eq(levels.id, levelId)), 'Level');
    if (level.departmentId !== departmentId) throw badRequest('Level does not belong to the selected department');
    if (!level.isActive) throw badRequest('Level is inactive');
    return { dept, level };
  }

  /** HR adds an employee: profile + login account (invite email) + first position record. */
  async create(input: EmployeeInput) {
    const tx = this.db.tx;
    const actor = currentUser();
    for (const r of input.roles) if (!canAssignRole(actor.roles, r)) throw forbidden(`You cannot grant the ${r} role`);
    const { level } = await this.validatePlacement(input.departmentId, input.levelId);
    await this.assertReportingManager(null, input.reportingManagerId);
    await this.assertCompanyEmail(input.email);
    if (await emailInUse(this.db, input.email)) throw conflict('This email is already used by another account. Every account needs its own email.', 'EMAIL_TAKEN');
    await this.assertSeatAvailable();
    const shiftId = input.workScheduleId ? await this.activeShift(input.workScheduleId) : await this.defaultShift();

    const salary = input.basicSalary ?? level.defaultSalary; // B7 auto-fill, HR may override
    const emp = one(
      await tx
        .insert(employees)
        .values({
          tenantId: actor.tenantId,
          employeeCode: await nextEmployeeCode(tx, actor.tenantId),
          fullName: input.fullName,
          email: input.email,
          cnic: input.cnic,
          fatherName: input.fatherName,
          fatherCnic: input.fatherCnic,
          bloodGroup: input.bloodGroup,
          emergencyContact: input.emergencyContact,
          contactNo: input.contactNo,
          dateOfBirth: input.dateOfBirth,
          departmentId: input.departmentId,
          levelId: input.levelId,
          designation: input.designation,
          reportingManagerId: input.reportingManagerId ?? null,
          hierarchyTier: input.hierarchyTier,
          joiningDate: input.joiningDate,
          basicSalary: salary,
          workScheduleId: shiftId,
          medicalEligible: input.medicalEligible ?? false,
          workArrangement: input.workArrangement ?? 'OFFICE',
          hidePhone: input.hidePhone ?? false,
          dependents: input.dependents ?? 0,
          socialLinks: input.socialLinks ?? {},
          noExperience: input.noExperience ?? false,
        })
        .returning(),
    );
    await tx.insert(employeePositions).values({
      tenantId: actor.tenantId,
      employeeId: emp.id,
      departmentId: emp.departmentId,
      levelId: emp.levelId,
      designation: emp.designation,
      salary,
      startDate: emp.joiningDate,
      changeType: 'JOINED',
      recordedByUserId: actor.userId,
    });
    await tx.insert(employeeShiftAssignments).values({ tenantId: actor.tenantId, employeeId: emp.id, workScheduleId: shiftId, effectiveFrom: emp.joiningDate, assignedByUserId: actor.userId });
    // HR either emails an invitation or sets the first password (the person can be asked to change it).
    const user = one(
      await tx
        .insert(users)
        .values({
          tenantId: actor.tenantId,
          email: input.email,
          employeeId: emp.id,
          status: input.password ? 'ACTIVE' : 'INVITED',
          passwordHash: input.password ? await hashPassword(input.password) : null,
          passwordChangedAt: input.password ? new Date() : null,
          mustChangePassword: !!input.password && input.mustChangePassword,
        })
        .returning(),
    );
    const roles = [...new Set([...input.roles, 'EMPLOYEE'])];
    await tx.insert(userRoles).values(roles.map((role) => ({ tenantId: actor.tenantId, userId: user.id, role })));
    await tx.update(employees).set({ userId: user.id }).where(eq(employees.id, emp.id));
    if (input.sendInvite && !input.password) await this.auth.sendTokenEmail(tx, actor.tenantId, user, 'INVITE', actor.userId);
    return { ...emp, userId: user.id };
  }

  /** New or changed login emails must use one of the company's email domains (when one is set). */
  private async assertCompanyEmail(email: string) {
    const [t] = await this.db.tx.select({ emailDomain: tenants.emailDomain, extraEmailDomains: tenants.extraEmailDomains }).from(tenants).where(eq(tenants.id, currentUser().tenantId));
    const domains = t ? companyEmailDomains(t) : [];
    const at = email.toLowerCase().split('@').pop();
    if (domains.length && !domains.includes(at ?? '')) {
      throw badRequest(`Company emails must end with ${domains.map((d) => `@${d}`).join(' or ')}`, 'EMAIL_DOMAIN');
    }
  }

  async update(id: string, input: EmployeeUpdateInput) {
    const tx = this.db.tx;
    const cur = one(await tx.select().from(employees).where(eq(employees.id, id)), 'Employee');
    if (input.departmentId || input.levelId) await this.validatePlacement(input.departmentId ?? cur.departmentId, input.levelId ?? cur.levelId);
    if (input.reportingManagerId !== undefined && input.reportingManagerId !== cur.reportingManagerId) await this.assertReportingManager(id, input.reportingManagerId);
    if (input.roles) {
      if (!currentUser().permissions.has(P.USERS_MANAGE_ACCESS)) throw forbidden('You are not allowed to change system roles');
      if (!cur.userId) throw badRequest('This employee has no login account, so roles cannot be assigned', 'NO_ACCOUNT');
    }
    if (input.email && input.email !== cur.email) await this.assertCompanyEmail(input.email);
    if (input.email && input.email !== cur.email && (await emailInUse(this.db, input.email, cur.userId ?? undefined))) {
      throw conflict('This email is already used by another account. Every account needs its own email.', 'EMAIL_TAKEN');
    }
    if (input.email && input.email !== cur.email && cur.userId) {
      await tx.update(users).set({ email: input.email }).where(eq(users.id, cur.userId));
    }
    const shiftChanged = input.workScheduleId !== undefined && input.workScheduleId !== cur.workScheduleId;
    if (input.workScheduleId === null) throw badRequest('Select a shift', 'SHIFT_REQUIRED');
    if (shiftChanged) await this.activeShift(input.workScheduleId!);
    const { roles, sendInvite: _s, password: _p, mustChangePassword: _m, ...rest } = input as EmployeeUpdateInput & { sendInvite?: unknown; password?: unknown; mustChangePassword?: unknown };
    if (input.employmentStatus === 'ACTIVE' && cur.employmentStatus !== 'ACTIVE') await this.assertSeatAvailable();
    if (input.noExperience && !cur.noExperience) await this.assertNoExperienceRecords(id);
    const updated = Object.keys(rest).length ? one(await tx.update(employees).set(rest).where(eq(employees.id, id)).returning()) : cur;
    if (shiftChanged) await this.recordShift(updated, input.workScheduleId!);
    const assignedRoles = roles && cur.userId ? await this.access.assignRoles(cur.userId, roles) : undefined;
    if (input.departmentId && input.departmentId !== cur.departmentId) await this.leaveTeamsOutside(id, input.departmentId);
    // Level/department/salary changes through edit are recorded as an adjustment in the position history.
    if (input.levelId && input.levelId !== cur.levelId) {
      await this.closeAndOpenPosition(updated, 'ADJUSTED', todayIn((await tenantInfo(tx)).timezone));
    }
    if (input.employmentStatus && input.employmentStatus !== 'ACTIVE' && cur.userId) {
      await this.disableUser(cur.userId);
    }
    // Status set back to Active in the edit form: same as Reactivate (login restored).
    if (input.employmentStatus === 'ACTIVE' && cur.employmentStatus !== 'ACTIVE') {
      await tx.update(employees).set({ exitDate: null }).where(eq(employees.id, id));
      if (cur.userId) await this.restoreLogin(cur.userId);
    }
    return assignedRoles ? { ...updated, roles: assignedRoles } : updated;
  }

  /** Teams belong to a department: someone who moves to another department leaves their old team. */
  private async leaveTeamsOutside(employeeId: string, departmentId: string) {
    await this.db.tx.execute(sql`
      delete from team_members tm using teams t
      where tm.team_id = t.id and tm.employee_id = ${employeeId} and t.department_id <> ${departmentId}`);
  }

  /** Subscription limit on active employees. */
  private async assertSeatAvailable() {
    const tx = this.db.tx;
    const [plan] = await tx.select({ max: tenants.maxEmployees }).from(tenants).where(eq(tenants.id, currentUser().tenantId));
    if (!plan?.max) return;
    const [{ n }] = (await tx.select({ n: sql<number>`count(*)::int` }).from(employees).where(eq(employees.employmentStatus, 'ACTIVE'))) as [{ n: number }];
    if (n >= plan.max) throw conflict(`Your plan allows ${plan.max} active employees. Contact your provider to raise the limit.`, 'PLAN_LIMIT');
  }

  /** Former employee comes back: ACTIVE again, exit date cleared, login restored if asked (and they had one). */
  async reactivate(id: string, restoreLogin: boolean) {
    const tx = this.db.tx;
    const cur = one(await tx.select().from(employees).where(eq(employees.id, id)), 'Employee');
    if (cur.employmentStatus === 'ACTIVE') throw badRequest('This employee is already active');
    await this.assertSeatAvailable();
    const emp = one(await tx.update(employees).set({ employmentStatus: 'ACTIVE', exitDate: null }).where(eq(employees.id, id)).returning());
    let login: 'restored' | 'invite_needed' | 'kept_disabled' | 'none' = 'none';
    if (cur.userId) {
      if (restoreLogin) login = (await this.restoreLogin(cur.userId)) ? 'restored' : 'invite_needed';
      else login = 'kept_disabled';
    }
    return { ...emp, login };
  }

  /**
   * Permanently deletes a former employee and everything that belongs to them (attendance, leave, payslips, documents…).
   * Only for people who have already left; links from other people's records (e.g. "approved by") are cleared.
   */
  async remove(id: string) {
    requireDelete();
    const tx = this.db.tx;
    const actor = currentUser();
    const cur = one(await tx.select().from(employees).where(eq(employees.id, id)), 'Employee');
    if (cur.employmentStatus === 'ACTIVE') throw badRequest('Terminate this employee first. Only former employees can be deleted.', 'STILL_ACTIVE');
    if (actor.employeeId === id) throw badRequest('You cannot delete yourself');
    if (cur.userId) {
      const roles = await tx.select({ role: userRoles.role }).from(userRoles).where(eq(userRoles.userId, cur.userId));
      if (roles.some((r) => r.role === 'SUPER_ADMIN')) throw badRequest('Remove the Company Admin role from this person before deleting them.', 'IS_ADMIN');
      await recordPurger.purge(tx, 'users', [cur.userId]);
    }
    await recordPurger.purge(tx, 'employees', [id]);
    return { id, fullName: cur.fullName, deleted: true };
  }

  /**
   * Gives a returning employee their login back: active if they have a password, otherwise still invited
   * (they set one from their invitation). Returns whether they can sign in right away.
   */
  private async restoreLogin(userId: string): Promise<boolean> {
    const tx = this.db.tx;
    const [u] = await tx.select({ hash: users.passwordHash }).from(users).where(eq(users.id, userId));
    await tx.update(users).set({ status: u?.hash ? 'ACTIVE' : 'INVITED' }).where(eq(users.id, userId));
    return !!u?.hash;
  }

  async disableUser(userId: string) {
    const tx = this.db.tx;
    await tx.update(users).set({ status: 'DISABLED', tokenVersion: sql`${users.tokenVersion} + 1` }).where(eq(users.id, userId));
    await tx.update(refreshTokens).set({ revokedAt: new Date() }).where(and(eq(refreshTokens.userId, userId), isNull(refreshTokens.revokedAt)));
  }

  async updateSelf(input: SelfProfileUpdateInput) {
    const employeeId = this.scope.requireEmployee();
    if (input.dateOfBirth) {
      // Employees may fill in their date of birth once; after that only HR changes it.
      const [cur] = await this.db.tx.select({ dob: employees.dateOfBirth }).from(employees).where(eq(employees.id, employeeId));
      if (cur?.dob && cur.dob !== input.dateOfBirth) throw forbidden('Your date of birth is already on record. Ask HR to change it.');
      if (input.dateOfBirth > todayIn((await tenantInfo(this.db.tx)).timezone)) throw badRequest('Date of birth cannot be in the future');
    }
    if (input.noExperience) await this.assertNoExperienceRecords(employeeId);
    if (Object.values(input).some((v) => v !== undefined)) await this.db.tx.update(employees).set(input).where(eq(employees.id, employeeId));
    // Same view as GET /me/profile, so HR-only fields (dependents) never come back to the employee.
    return this.get(employeeId);
  }

  /** "No previous experience" can't be ticked while experience records exist. */
  private async assertNoExperienceRecords(employeeId: string) {
    const [{ n }] = (await this.db.tx.select({ n: sql<number>`count(*)::int` }).from(employeeExperiences).where(eq(employeeExperiences.employeeId, employeeId))) as [{ n: number }];
    if (n > 0) throw badRequest('Remove the previous experience entries first, then tick "No previous experience".', 'HAS_EXPERIENCE');
  }

  /* ---------------- B8 promotions ---------------- */

  private async closeAndOpenPosition(
    emp: typeof employees.$inferSelect,
    changeType: 'PROMOTED' | 'TRANSFERRED' | 'ADJUSTED',
    effectiveDate: string,
    notes?: string,
  ) {
    const tx = this.db.tx;
    const [open] = await tx
      .select()
      .from(employeePositions)
      .where(and(eq(employeePositions.employeeId, emp.id), isNull(employeePositions.endDate)))
      .orderBy(desc(employeePositions.startDate))
      .limit(1);
    if (open && effectiveDate < open.startDate) throw badRequest('Effective date is before the current position started');
    if (open) await tx.update(employeePositions).set({ endDate: effectiveDate }).where(eq(employeePositions.id, open.id));
    await tx.insert(employeePositions).values({
      tenantId: emp.tenantId,
      employeeId: emp.id,
      departmentId: emp.departmentId,
      levelId: emp.levelId,
      designation: emp.designation,
      salary: emp.basicSalary,
      startDate: effectiveDate,
      changeType,
      notes,
      recordedByUserId: currentUser().userId,
    });
  }

  async promote(id: string, input: PromotionInput) {
    const tx = this.db.tx;
    const cur = one(await tx.select().from(employees).where(eq(employees.id, id)), 'Employee');
    const departmentId = input.departmentId ?? cur.departmentId;
    const { level } = await this.validatePlacement(departmentId, input.levelId);
    const [curLevel] = await tx.select().from(levels).where(eq(levels.id, cur.levelId));
    if (input.levelId === cur.levelId && departmentId === cur.departmentId) throw badRequest('Choose a different level');
    const changeType = departmentId === cur.departmentId && level.rank > (curLevel?.rank ?? -1) ? 'PROMOTED' : departmentId !== cur.departmentId ? 'TRANSFERRED' : 'ADJUSTED';
    const updated = one(
      await tx
        .update(employees)
        .set({
          departmentId,
          levelId: input.levelId,
          designation: input.designation ?? level.title,
          basicSalary: input.salary ?? level.defaultSalary, // B8: new level default, editable by HR
        })
        .where(eq(employees.id, id))
        .returning(),
    );
    if (departmentId !== cur.departmentId) await this.leaveTeamsOutside(id, departmentId);
    await this.closeAndOpenPosition(updated, changeType, input.effectiveDate, input.notes);
    await this.notify.notifyEmployees([id], {
      type: 'employee.promoted',
      title: changeType === 'PROMOTED' ? `Congratulations! You've been promoted to ${level.code} – ${updated.designation}` : `Your position was updated to ${level.code} – ${updated.designation}`,
      link: '/profile',
    });
    return updated;
  }

  async positions(id: string) {
    const user = currentUser();
    if (user.employeeId !== id && !user.permissions.has(P.EMPLOYEES_READ_ALL)) {
      await this.scope.assertCanView(id, P.EMPLOYEES_READ_ALL, P.EMPLOYEES_READ_TEAM);
    }
    const rows = await this.db.tx
      .select({
        id: employeePositions.id,
        designation: employeePositions.designation,
        levelCode: levels.code,
        levelTitle: levels.title,
        departmentName: departments.name,
        salary: employeePositions.salary,
        startDate: employeePositions.startDate,
        endDate: employeePositions.endDate,
        changeType: employeePositions.changeType,
        notes: employeePositions.notes,
        createdAt: employeePositions.createdAt,
      })
      .from(employeePositions)
      .innerJoin(levels, eq(levels.id, employeePositions.levelId))
      .innerJoin(departments, eq(departments.id, employeePositions.departmentId))
      .where(eq(employeePositions.employeeId, id))
      .orderBy(asc(employeePositions.startDate), asc(employeePositions.createdAt));
    const showSalary = user.employeeId === id || user.permissions.has(P.EMPLOYEES_READ_ALL);
    return rows.map((r) => ({ ...r, salary: showSalary ? r.salary : null }));
  }

  async recentPromotions() {
    return this.db.tx
      .select({
        id: employeePositions.id,
        employeeId: employees.id,
        fullName: employees.fullName,
        avatarFileId: employees.avatarFileId,
        designation: employeePositions.designation,
        levelCode: levels.code,
        levelTitle: levels.title,
        departmentName: departments.name,
        changeType: employeePositions.changeType,
        startDate: employeePositions.startDate,
        notes: employeePositions.notes,
      })
      .from(employeePositions)
      .innerJoin(employees, eq(employees.id, employeePositions.employeeId))
      .innerJoin(levels, eq(levels.id, employeePositions.levelId))
      .innerJoin(departments, eq(departments.id, employeePositions.departmentId))
      .where(inArray(employeePositions.changeType, ['PROMOTED', 'TRANSFERRED', 'ADJUSTED']))
      .orderBy(desc(employeePositions.startDate), desc(employeePositions.createdAt))
      .limit(200);
  }

  /* ---------------- B5 directory ---------------- */

  async directory(q: { search?: string; departmentId?: string }) {
    const tx = this.db.tx;
    const t = await tenantInfo(tx);
    const conds: SQL[] = [eq(employees.employmentStatus, 'ACTIVE')];
    const seesAll = currentUser().permissions.has(P.EMPLOYEES_READ_ALL);
    const phonesPrivate = t.settings.directoryShowPhone === false;
    if (q.search) {
      const digits = q.search.replace(/\D/g, '');
      // Phone search only finds numbers the searcher may see (hidden numbers never match for colleagues).
      const byPhone =
        digits.length >= 4 && (seesAll || !phonesPrivate)
          ? and(sql`regexp_replace(coalesce(${employees.contactNo}, ''), '\D', '', 'g') like ${`%${digits}%`}`, seesAll ? undefined : eq(employees.hidePhone, false))
          : undefined;
      conds.push(or(ilike(employees.fullName, like(q.search)), ilike(employees.designation, like(q.search)), ilike(departments.name, like(q.search)), ilike(employees.email, like(q.search)), ilike(employees.employeeCode, like(q.search)), byPhone)!);
    }
    if (q.departmentId) conds.push(eq(employees.departmentId, q.departmentId));
    const rows = await tx
      .select({
        id: employees.id,
        employeeCode: employees.employeeCode,
        fullName: employees.fullName,
        avatarFileId: employees.avatarFileId,
        email: employees.email,
        contactNo: employees.contactNo,
        hidePhone: employees.hidePhone,
        departmentId: employees.departmentId,
        departmentName: departments.name,
        designation: employees.designation,
        reportingManagerId: employees.reportingManagerId,
        reportingManagerName: manager.fullName,
        levelCode: levels.code,
        levelTitle: levels.title,
        hierarchyTier: employees.hierarchyTier,
        joiningDate: employees.joiningDate,
      })
      .from(employees)
      .innerJoin(departments, eq(departments.id, employees.departmentId))
      .innerJoin(levels, eq(levels.id, employees.levelId))
      .leftJoin(manager, eq(manager.id, employees.reportingManagerId))
      .where(and(...conds))
      .orderBy(asc(employees.fullName))
      .limit(500);
    const today = todayIn(t.timezone);
    const user = currentUser();
    const seesAllPhones = user.permissions.has(P.EMPLOYEES_READ_ALL);
    return rows.map(({ joiningDate, hidePhone, contactNo, ...r }) => ({
      ...r,
      // Hidden numbers never leave the server for colleagues; HR / admins and the person still see them.
      contactNo: (hidePhone || phonesPrivate) && !seesAllPhones && r.id !== user.employeeId ? null : contactNo,
      phoneHidden: hidePhone || phonesPrivate,
      level: `${r.levelCode} – ${r.levelTitle}`,
      tenure: tenureLabel(joiningDate, today),
      // Joining date in the directory only when the company allows it (B5); the same wording as on profiles.
      since: t.settings.directoryShowJoinDate ? joinedLabel(joiningDate) : null,
    }));
  }

  /**
   * Organisational hierarchy, top to bottom (B5): company → CEO → Directors → … built from reporting managers.
   * Each person comes with `parentId` (who they are drawn under) and `placedBy` (MANAGER, or how it was inferred
   * when no valid manager is set), so the chart is always one finite tree that follows the latest data.
   */
  async orgChart() {
    const tx = this.db.tx;
    const rows = await tx
      .select({
        id: employees.id,
        fullName: employees.fullName,
        designation: employees.designation,
        avatarFileId: employees.avatarFileId,
        departmentId: employees.departmentId,
        departmentName: departments.name,
        hierarchyTier: employees.hierarchyTier,
        reportingManagerId: employees.reportingManagerId,
      })
      .from(employees)
      .innerJoin(departments, eq(departments.id, employees.departmentId))
      .where(eq(employees.employmentStatus, 'ACTIVE'))
      .orderBy(asc(employees.fullName));
    const heads = await tx.select({ id: departments.id, head: departments.headEmployeeId }).from(departments);
    const leads = await tx.select({ employeeId: teamMembers.employeeId, lead: teams.leadEmployeeId }).from(teamMembers).innerJoin(teams, eq(teams.id, teamMembers.teamId)).where(eq(teams.isActive, true));
    const placement = buildOrgChart(rows, {
      departmentHeads: Object.fromEntries(heads.map((h) => [h.id, h.head])),
      teamLeads: Object.fromEntries(leads.map((l) => [l.employeeId, l.lead])),
    });
    const teamOf = new Map(leads.map((l) => [l.employeeId, l]));
    const teamIdOf = new Map((await tx.select({ employeeId: teamMembers.employeeId, teamId: teamMembers.teamId }).from(teamMembers)).map((m) => [m.employeeId, m.teamId]));
    return rows.map((r) => {
      const p = placement.get(r.id)!;
      return { ...r, teamId: teamOf.has(r.id) ? (teamIdOf.get(r.id) ?? null) : null, parentId: p.parentId, placedBy: p.via, managerIgnored: !!p.cycle || (!!r.reportingManagerId && p.via !== 'MANAGER') };
    });
  }

  /** Departments with their teams and Team Leads, for the "Departments & teams" org chart (B5). */
  async orgStructure() {
    const tx = this.db.tx;
    const depts = await tx
      .select({ id: departments.id, name: departments.name, code: departments.code, headEmployeeId: departments.headEmployeeId })
      .from(departments)
      .where(eq(departments.isActive, true))
      .orderBy(asc(departments.name));
    const ts = await tx
      .select({ id: teams.id, name: teams.name, departmentId: teams.departmentId, leadEmployeeId: teams.leadEmployeeId })
      .from(teams)
      .where(eq(teams.isActive, true))
      .orderBy(asc(teams.name));
    return depts.map((d) => ({ ...d, teams: ts.filter((t) => t.departmentId === d.id) }));
  }

  /** A manager must be another existing employee, and the chain above them must not lead back to this person. */
  private async assertReportingManager(employeeId: string | null, managerId: string | null | undefined) {
    if (!managerId) return;
    if (employeeId && managerId === employeeId) throw badRequest('An employee cannot report to themselves', 'SELF_REPORTING');
    const tx = this.db.tx;
    const [m] = await tx.select({ id: employees.id }).from(employees).where(eq(employees.id, managerId));
    if (!m) throw badRequest('The selected reporting manager was not found', 'MANAGER_NOT_FOUND');
    if (!employeeId) return;
    // Walk up from the new manager; reaching this employee means the change would create a loop.
    const chain = await tx.execute(sql`
      with recursive up(id, manager_id, depth) as (
        select id, reporting_manager_id, 1 from employees where id = ${managerId}
        union all
        select e.id, e.reporting_manager_id, up.depth + 1 from employees e join up on e.id = up.manager_id where up.depth < 500
      ) cycle id set is_cycle using path
      select 1 from up where id = ${employeeId} limit 1`);
    if (chain.rows.length) throw badRequest('This would create a circular reporting line: the selected manager already reports (directly or indirectly) to this employee.', 'CIRCULAR_REPORTING');
  }

  /* ---------------- B6 headcount ---------------- */

  async headcount() {
    const tx = this.db.tx;
    const t = await tenantInfo(tx);
    const since30 = addDays(todayIn(t.timezone), -30);
    const byStatus = await tx.select({ status: employees.employmentStatus, n: sql<number>`count(*)::int` }).from(employees).groupBy(employees.employmentStatus);
    const byDepartment = await tx
      .select({ departmentId: departments.id, name: departments.name, n: sql<number>`count(${employees.id})::int` })
      .from(departments)
      .leftJoin(employees, and(eq(employees.departmentId, departments.id), eq(employees.employmentStatus, 'ACTIVE')))
      .groupBy(departments.id, departments.name)
      .orderBy(asc(departments.name));
    const byTeam = await tx
      .select({ teamId: teams.id, name: teams.name, n: sql<number>`count(${teamMembers.employeeId})::int` })
      .from(teams)
      .leftJoin(teamMembers, eq(teamMembers.teamId, teams.id))
      .groupBy(teams.id, teams.name)
      .orderBy(asc(teams.name));
    const monthly = await tx.execute(sql`
      with months as (
        select to_char(d, 'YYYY-MM') as m from generate_series(date_trunc('month', now()) - interval '11 months', date_trunc('month', now()), interval '1 month') d
      )
      select m as month,
        (select count(*)::int from employees e where to_char(e.joining_date, 'YYYY-MM') = m) as joined,
        (select count(*)::int from employees e where e.exit_date is not null and to_char(e.exit_date, 'YYYY-MM') = m) as left
      from months order by m`);
    const recentJoiners = await tx
      .select({ id: employees.id, fullName: employees.fullName, designation: employees.designation, departmentName: departments.name, date: employees.joiningDate })
      .from(employees)
      .innerJoin(departments, eq(departments.id, employees.departmentId))
      .orderBy(desc(employees.joiningDate))
      .limit(10);
    const leavers = await tx
      .select({ id: employees.id, fullName: employees.fullName, designation: employees.designation, departmentName: departments.name, status: employees.employmentStatus, date: employees.exitDate })
      .from(employees)
      .innerJoin(departments, eq(departments.id, employees.departmentId))
      .where(inArray(employees.employmentStatus, ['RESIGNED', 'TERMINATED']))
      .orderBy(desc(employees.exitDate))
      .limit(50);
    const [{ n: newRegistrations }] = (await tx.select({ n: sql<number>`count(*)::int` }).from(employees).where(gte(employees.joiningDate, since30))) as [{ n: number }];
    const s = (k: string) => byStatus.find((b) => b.status === k)?.n ?? 0;
    return {
      total: byStatus.reduce((a, b) => a + b.n, 0),
      active: s('ACTIVE'),
      inactive: s('INACTIVE'),
      resigned: s('RESIGNED'),
      terminated: s('TERMINATED'),
      newRegistrations,
      byDepartment,
      byTeam,
      monthly: monthly.rows,
      recentJoiners,
      leavers,
    };
  }
}
