// VibeBoss keeps startup failures in the local crash log. There is no native uploader.
export const crashReportingAvailable = false;

export const setCrashReportsEnabled = (_enabled: boolean): Promise<void> => Promise.resolve();
