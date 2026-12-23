import { describe, expect, it } from 'vitest';
import {
  describeCronSchedule,
  getScheduleHoursUtc,
  isSystemTimerUnit,
  isValidCronSchedule,
} from '../shared/jobs.js';
import {
  buildJobsProbeScript,
  detectScriptLanguage,
  extractScriptPath,
  isSafeScriptPath,
  isValidCronId,
  isValidSystemdUnit,
  parseJobsProbeOutput,
  shellSingleQuote,
  slugifyJobName,
  validateJobCommand,
  validateLogFilePath,
  validateScriptContent,
} from '../server/jobs.js';

describe('Jobs shared scheduling helpers', () => {
  it('validates cron expressions and special keywords', () => {
    expect(isValidCronSchedule('*/5 * * * *')).toBe(true);
    expect(isValidCronSchedule('15 3 * * *')).toBe(true);
    expect(isValidCronSchedule('0 4 * * 0')).toBe(true);
    expect(isValidCronSchedule('0 9 */4 * *')).toBe(true);
    expect(isValidCronSchedule('@daily')).toBe(true);
    expect(isValidCronSchedule('bad cron')).toBe(false);
    expect(isValidCronSchedule('0 3 * * * && rm -rf /')).toBe(false);
  });

  it('humanizes cron schedules and plots UTC hours', () => {
    expect(describeCronSchedule('*/5 * * * *')).toBe('Every 5 min');
    expect(describeCronSchedule('15 3 * * *')).toBe('Daily 03:15 UTC');
    expect(describeCronSchedule('30 3 * * 0')).toBe('Sundays 03:30 UTC');
    expect(describeCronSchedule('0 9 */4 * *')).toBe('Every 4 days 09:00');
    expect(getScheduleHoursUtc('15 3 * * *')).toEqual([3]);
    expect(getScheduleHoursUtc('0 */6 * * *')).toEqual([0, 6, 12, 18]);
    expect(isSystemTimerUnit('apt-daily-upgrade.timer')).toBe(true);
    expect(isSystemTimerUnit('docker-autoupdate.timer')).toBe(false);
    expect(isSystemTimerUnit('home-healthcheck.timer')).toBe(false);
  });
});

describe('Jobs backend validation & parser', () => {
  it('rejects unsafe unit names, log paths, and multiline commands', () => {
    expect(isValidSystemdUnit('docker-autoupdate.timer')).toBe(true);
    expect(isValidSystemdUnit('foo;rm -rf /.timer')).toBe(false);
    expect(isValidSystemdUnit('../bad.timer')).toBe(false);
    expect(isValidCronId('nightly-backup_1')).toBe(true);
    expect(isValidCronId('bad id!')).toBe(false);
    expect(validateJobCommand('/usr/bin/echo hi')).toBe('/usr/bin/echo hi');
    expect(() => validateJobCommand('echo a\necho b')).toThrow();
    expect(validateLogFilePath('/var/log/backup.log')).toBe('/var/log/backup.log');
    expect(() => validateLogFilePath('/var/log/../etc/passwd')).toThrow();
    expect(shellSingleQuote("it's")).toBe("'it'\"'\"'s'");
    expect(slugifyJobName('Nightly DB Backup!')).toBe('nightly-db-backup');
    expect(isSafeScriptPath('$HOME/.local/state/house-tour-jobs/scripts/backup.sh')).toBe(true);
    expect(isSafeScriptPath('/usr/local/bin/docker-autoupdate.py')).toBe(true);
    expect(isSafeScriptPath('/etc/passwd')).toBe(false);
    expect(isSafeScriptPath('/tmp/../evil.sh')).toBe(false);
    expect(extractScriptPath('/usr/bin/python3 /usr/local/bin/cleanup.py >> /tmp/c.log 2>&1')).toBe(
      '/usr/local/bin/cleanup.py',
    );
    expect(detectScriptLanguage('/tmp/run.py')).toBe('python');
    expect(detectScriptLanguage('/tmp/run.mjs')).toBe('node');
    expect(validateScriptContent('#!/bin/sh\necho hi')).toBe('#!/bin/sh\necho hi');
    expect(() => validateScriptContent('')).toThrow();
    expect(() => validateScriptContent('a\0b')).toThrow();
  });

  it('parses systemd timers, UI-managed cron jobs, paused cron jobs, and running PIDs', () => {
    const raw = [
      '__JOBS_TIMERS__',
      '__JOBS_TIMER_META__',
      '__UNIT__:docker-autoupdate.timer',
      'Description=Run Weekly Docker Auto-Update every Sunday at 03:30 UTC',
      'ActiveState=active',
      'SubState=waiting',
      'UnitFileState=enabled',
      'Triggers=docker-autoupdate.service',
      'NextElapseUSecRealtime=Sun 2026-12-27 03:30:16 UTC',
      'LastTriggerUSec=Sun 2026-12-20 03:31:03 UTC',
      '__SVC__:docker-autoupdate.service',
      'ActiveState=inactive',
      'SubState=dead',
      'Result=success',
      'ExecMainStatus=0',
      'ExecStart={ path=/usr/bin/python3 ; argv[]=/usr/bin/python3 /usr/local/bin/docker-autoupdate.py ; }',
      '__UNIT__:apt-daily.timer',
      'Description=Daily apt download activities',
      'ActiveState=active',
      'SubState=waiting',
      'UnitFileState=enabled',
      'Triggers=apt-daily.service',
      '__SVC__:apt-daily.service',
      'ActiveState=inactive',
      'Result=success',
      'ExecMainStatus=0',
      '__JOBS_CRON__',
      '# house-tour-job:immich-mirror | name=Immich Mirror | desc=Nightly rsync',
      '15 3 * * * rsync -az /a/ /b/ >> /home/ubuntu/immich-sync.log 2>&1',
      '# house-tour-job:paused-job | name=Paused Task',
      '# DISABLED_BY_HT: 0 2 * * * /usr/local/bin/old-job.sh',
      '__JOBS_PIDS__',
      'immich-mirror=4242',
    ].join('\n');

    const jobs = parseJobsProbeOutput(raw, { id: 'oci', name: 'oci-arm-ts' });
    expect(jobs).toHaveLength(4);

    const mirror = jobs.find((j) => j.target === 'immich-mirror');
    expect(mirror?.status).toBe('running');
    expect(mirror?.runningPid).toBe(4242);
    expect(mirror?.managedByUi).toBe(true);
    expect(mirror?.logFile).toBe('/home/ubuntu/immich-sync.log');

    const paused = jobs.find((j) => j.target === 'paused-job');
    expect(paused?.enabled).toBe(false);
    expect(paused?.status).toBe('disabled');

    const autoUpdate = jobs.find((j) => j.target === 'docker-autoupdate.timer');
    expect(autoUpdate?.isSystem).toBe(false);
    expect(autoUpdate?.status).toBe('active');
    expect(autoUpdate?.command).toBe('/usr/bin/python3 /usr/local/bin/docker-autoupdate.py');

    const apt = jobs.find((j) => j.target === 'apt-daily.timer');
    expect(apt?.isSystem).toBe(true);
    // Homelab jobs sort before OS system timers
    expect(jobs[jobs.length - 1]?.target).toBe('apt-daily.timer');
  });

  it('builds probe script and handles schedule/system timer helpers', () => {
    const script = buildJobsProbeScript();
    expect(script).toContain('__JOBS_CRON__');
    expect(script).toContain('__JOBS_PIDS__');
    expect(describeCronSchedule('0 * * * *')).toBe('Hourly at :00');
    expect(describeCronSchedule('@daily')).toBe('Every day at 00:00 UTC');
    expect(describeCronSchedule('0 */6 * * *')).toBe('Every 6h at :00');
    expect(describeCronSchedule('30 2 */3 * *')).toBe('Every 3 days 02:30');
    expect(describeCronSchedule('0 4 15 * *')).toBe('Monthly day 15 04:00');
    expect(getScheduleHoursUtc('0 3,15 * * *')).toEqual([3, 15]);
    expect(getScheduleHoursUtc('0 */6 * * *')).toEqual([0, 6, 12, 18]);
    expect(getScheduleHoursUtc('*/5 * * * *')).toHaveLength(24);
    expect(getScheduleHoursUtc('Sun *-*-* 03:30:00')).toEqual([3]);
    expect(isSystemTimerUnit('systemd-tmpfiles-clean.timer')).toBe(true);
    expect(isSystemTimerUnit('docker-autoupdate.timer')).toBe(false);
    expect(isValidCronId('backup-1')).toBe(true);
    expect(isValidCronId('bad id!')).toBe(false);
    expect(isValidSystemdUnit('backup.timer')).toBe(true);
    expect(isValidSystemdUnit('../etc/passwd')).toBe(false);
    expect(detectScriptLanguage('/tmp/x.py')).toBe('python');
    expect(detectScriptLanguage('/tmp/x.mjs')).toBe('node');
    expect(detectScriptLanguage('/tmp/x.sh')).toBe('sh');
    expect(extractScriptPath('/usr/bin/python3 /usr/local/bin/job.py --flag')).toBe('/usr/local/bin/job.py');
    expect(isSafeScriptPath('/usr/local/bin/job.py')).toBe(true);
    expect(isSafeScriptPath('../job.sh')).toBe(false);
    expect(slugifyJobName('My Nightly Backup!')).toBe('my-nightly-backup');
    expect(shellSingleQuote("a'b")).toBe("'a'\"'\"'b'");
    expect(validateJobCommand('echo ok')).toBe('echo ok');
    expect(validateLogFilePath('/var/log/job.log')).toBe('/var/log/job.log');
    expect(validateScriptContent('#!/usr/bin/env bash\necho ok\n')).toContain('echo ok');
    expect(() => validateScriptContent('')).toThrow();
    expect(() => validateScriptContent('x'.repeat(70 * 1024))).toThrow();
    expect(() => validateJobCommand('echo a\necho b')).toThrow();
    expect(() => validateJobCommand('')).toThrow();
    expect(() => validateLogFilePath('relative/job.log')).toThrow();
    expect(() => validateLogFilePath('/tmp/job;rm.log')).toThrow();
    expect(extractScriptPath('bash /opt/scripts/run.sh')).toBe('/opt/scripts/run.sh');
    expect(extractScriptPath('echo hello')).toBeUndefined();
    expect(detectScriptLanguage('/opt/a.bash')).toBe('bash');
    expect(detectScriptLanguage('/opt/a.js')).toBe('node');
    expect(isSafeScriptPath('/home/user/bin/run.sh')).toBe(true);
    expect(isSafeScriptPath('/etc/shadow')).toBe(false);
    expect(isSafeScriptPath('/home/user/../../etc/passwd')).toBe(false);
    expect(isValidCronSchedule('0 0 * * *')).toBe(true);
    expect(isValidCronSchedule('99 0 * * *')).toBe(false);
    expect(isValidCronSchedule('0 25 * * *')).toBe(false);
    expect(isValidCronSchedule('0 0 32 * *')).toBe(false);
    expect(isValidCronSchedule('0 0 * 13 *')).toBe(false);
    expect(isValidCronSchedule('0 0 * * 8')).toBe(false);
    expect(isValidCronSchedule('@reboot')).toBe(true);
    expect(isValidCronSchedule('@bogus')).toBe(false);
    expect(describeCronSchedule('*/10 * * * *')).toBe('Every 10 min');
    expect(describeCronSchedule('0 3 * * 1')).toBe('Mondays 03:00 UTC');
    expect(describeCronSchedule('@hourly')).toBe('Every hour');
    expect(describeCronSchedule('@weekly')).toBe('Sundays at 00:00 UTC');
    expect(describeCronSchedule('@monthly')).toBe('1st of month at 00:00 UTC');
    expect(describeCronSchedule('@reboot')).toBe('On system boot');
    expect(getScheduleHoursUtc('@hourly')).toHaveLength(24);
    expect(getScheduleHoursUtc('@daily')).toEqual([0]);
    expect(getScheduleHoursUtc('@reboot')).toEqual([]);
  });

  it('parses failed systemd units, disabled timers, and plain cron entries', () => {
    const raw = [
      '__JOBS_TIMERS__',
      '__JOBS_TIMER_META__',
      '__UNIT__:broken.timer',
      'Description=Broken task',
      'ActiveState=failed',
      'SubState=failed',
      'UnitFileState=enabled',
      'Triggers=broken.service',
      '__SVC__:broken.service',
      'ActiveState=failed',
      'Result=exit-code',
      'ExecMainStatus=1',
      '__UNIT__:paused.timer',
      'Description=Paused task',
      'ActiveState=inactive',
      'SubState=dead',
      'UnitFileState=disabled',
      '__JOBS_CRON__',
      '0 6 * * * /usr/local/bin/plain.sh',
      '__JOBS_PIDS__',
    ].join('\n');
    const parsed = parseJobsProbeOutput(raw, { id: 'node-b', name: 'node-b' });
    expect(parsed.find((j) => j.target === 'broken.timer')?.status).toBe('failed');
    expect(parsed.find((j) => j.target === 'paused.timer')?.status).toBe('disabled');
    expect(parsed.find((j) => j.command === '/usr/local/bin/plain.sh')?.managedByUi).toBe(false);
  });
});
