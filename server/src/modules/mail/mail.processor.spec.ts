import { Logger } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import { DelayedError, Job } from 'bullmq';
import { MailProcessor } from './mail.processor';
import { MailService } from './mail.service';
import {
  MAIL_JOB_FORMAT,
  MAIL_QUEUE,
  MailJobData
} from './mail-queue.constants';
import {
  MAIL_QUEUE_REF,
  type MailQueueRef
} from '../core/metrics/metrics.module';
import { MetricsService } from '../core/metrics/metrics.service';

interface ProcessorHarness {
  processor: MailProcessor;
  deliver: jest.Mock;
  recordMailJob: jest.Mock;
  getJobCounts: jest.Mock;
  mailQueueRef: MailQueueRef;
}

async function createProcessor(
  deliver: jest.Mock = jest.fn().mockResolvedValue(undefined)
): Promise<ProcessorHarness> {
  const recordMailJob = jest.fn();
  const getJobCounts = jest.fn().mockResolvedValue({ waiting: 2, failed: 1 });
  const mailQueueRef: MailQueueRef = { getJobCounts: () => null };

  const moduleRef: TestingModule = await Test.createTestingModule({
    providers: [
      MailProcessor,
      { provide: MailService, useValue: { deliver } },
      { provide: getQueueToken(MAIL_QUEUE), useValue: { getJobCounts } },
      { provide: MAIL_QUEUE_REF, useValue: mailQueueRef },
      { provide: MetricsService, useValue: { recordMailJob } }
    ]
  }).compile();

  return {
    processor: moduleRef.get<MailProcessor>(MailProcessor),
    deliver,
    recordMailJob,
    getJobCounts,
    mailQueueRef
  };
}

describe('MailProcessor', () => {
  it('delivers the job payload via MailService', async () => {
    const { processor, deliver } = await createProcessor();

    const data: MailJobData = {
      format: MAIL_JOB_FORMAT,
      to: 'user@example.com',
      subject: 'Hi',
      html: '<p>hello</p>'
    };
    // @ts-expect-error minimal Job stub — process() only reads `data`
    const job: Job<MailJobData> = { data };

    await processor.process(job);

    expect(deliver).toHaveBeenCalledWith(data);
  });

  // During a rolling deploy a node of the old build takes the jobs of the new one.
  it('gives back a job of a newer format and does not deliver it', async () => {
    const { processor, deliver } = await createProcessor();
    const moveToDelayed = jest.fn().mockResolvedValue(undefined);

    // @ts-expect-error minimal Job stub: process() reads `data` and defers
    const job: Job<MailJobData> = {
      data: {
        format: MAIL_JOB_FORMAT + 1,
        to: 'user@example.com',
        subject: 'Hi',
        html: '<p>x</p>'
      },
      moveToDelayed
    };

    await expect(processor.process(job, 'lock-1')).rejects.toBeInstanceOf(
      DelayedError
    );
    expect(moveToDelayed).toHaveBeenCalledWith(expect.any(Number), 'lock-1');
    expect(deliver).not.toHaveBeenCalled();
  });

  it('propagates delivery errors so BullMQ can retry', async () => {
    const deliver = jest.fn().mockRejectedValue(new Error('smtp down'));
    const { processor } = await createProcessor(deliver);

    // @ts-expect-error minimal Job stub — process() only reads `data`
    const job: Job<MailJobData> = {
      data: {
        format: MAIL_JOB_FORMAT,
        to: 'user@example.com',
        subject: 'Hi',
        html: '<p>x</p>'
      }
    };

    await expect(processor.process(job)).rejects.toThrow('smtp down');
  });

  it('wires the queue-depth ref to the queue job counts', async () => {
    const { mailQueueRef, getJobCounts } = await createProcessor();

    const counts = await mailQueueRef.getJobCounts();

    expect(getJobCounts).toHaveBeenCalledWith(
      'waiting',
      'active',
      'delayed',
      'failed'
    );
    expect(counts).toEqual({ waiting: 2, failed: 1 });
  });

  it('records a completed outcome on the completed worker event', async () => {
    const { processor, recordMailJob } = await createProcessor();

    processor.onCompleted();

    expect(recordMailJob).toHaveBeenCalledWith('completed');
  });

  it('records a retried outcome for a failed attempt that BullMQ retries', async () => {
    const { processor, recordMailJob } = await createProcessor();

    // @ts-expect-error minimal Job stub — onFailed reads the attempts and logging fields
    const job: Job<MailJobData> = {
      id: '1',
      attemptsMade: 2,
      opts: { attempts: 3 },
      data: {
        format: MAIL_JOB_FORMAT,
        to: 'user@example.com',
        subject: 'Hi',
        html: '<p>x</p>'
      }
    };

    processor.onFailed(job, new Error('smtp down'));

    expect(recordMailJob).toHaveBeenCalledWith('retried');
  });

  it('records a failed outcome when the last attempt fails', async () => {
    const { processor, recordMailJob } = await createProcessor();

    // @ts-expect-error minimal Job stub — onFailed reads the attempts and logging fields
    const job: Job<MailJobData> = {
      id: '1',
      attemptsMade: 3,
      opts: { attempts: 3 },
      data: {
        format: MAIL_JOB_FORMAT,
        to: 'user@example.com',
        subject: 'Hi',
        html: '<p>x</p>'
      }
    };

    processor.onFailed(job, new Error('smtp down'));

    expect(recordMailJob).toHaveBeenCalledWith('failed');
  });

  it('logs a masked recipient on the failed worker event', async () => {
    const { processor } = await createProcessor();
    const loggerError = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation();

    // @ts-expect-error minimal Job stub — onFailed only reads logging fields
    const job: Job<MailJobData> = {
      id: 'j1',
      attemptsMade: 1,
      opts: { attempts: 3 },
      data: {
        format: MAIL_JOB_FORMAT,
        to: 'alice.private@example.com',
        subject: 'Hi',
        html: '<p>x</p>'
      }
    };

    processor.onFailed(job, new Error('smtp down'));

    expect(loggerError).toHaveBeenCalledWith(
      'Mail job j1 to a***e@example.com failed (attempt 1)',
      expect.any(Error)
    );
    expect(JSON.stringify(loggerError.mock.calls)).not.toContain(
      'alice.private@example.com'
    );
    loggerError.mockRestore();
  });
});
