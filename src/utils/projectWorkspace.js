const MISSING_PROJECT_MARKERS = [
  '本地工程目录不存在',
  '本地工程缺少 template.xml 或 projectFile.xml',
  'No such file or directory',
  'os error 2',
  '系统找不到指定的文件',
  '系统找不到指定的路径',
];

export function getProjectWorkspaceErrorMessage(error) {
  if (typeof error === 'string') return error;
  return error?.message || String(error || '');
}

export function isProjectWorkspaceMissingError(error) {
  const message = getProjectWorkspaceErrorMessage(error);
  return MISSING_PROJECT_MARKERS.some((marker) => message.includes(marker));
}
