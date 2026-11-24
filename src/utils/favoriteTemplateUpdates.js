export function isTemplateVersionOutdated(
  templateVersion,
  latestTemplateVersion,
) {
  const current = String(templateVersion ?? '').trim();
  const latest = String(latestTemplateVersion ?? '').trim();
  return Boolean(current && latest && current !== latest);
}

export function collectFavoriteTemplateUpdates(
  templates,
  acknowledgedVersions = {},
) {
  const acknowledged =
    acknowledgedVersions && typeof acknowledgedVersions === 'object'
      ? acknowledgedVersions
      : {};
  const seen = new Set();

  return (Array.isArray(templates) ? templates : []).flatMap((template) => {
    const templateId = String(template?.templateId || template?.id || '').trim();
    const templateVersion = String(template?.templateVersion ?? '').trim();
    const latestTemplateVersion = String(
      template?.latestTemplateVersion ?? '',
    ).trim();
    if (
      !templateId ||
      !templateVersion ||
      !latestTemplateVersion ||
      seen.has(templateId)
    ) {
      return [];
    }
    seen.add(templateId);

    if (!isTemplateVersionOutdated(templateVersion, latestTemplateVersion)) {
      return [];
    }
    const noticeVersion = `${templateVersion}=>${latestTemplateVersion}`;
    if (String(acknowledged[templateId] ?? '').trim() === noticeVersion) {
      return [];
    }

    const rawName = String(
      template?.title || template?.templateName || templateId,
    ).trim();
    const name = rawName.endsWith('模板') ? rawName : `${rawName}模板`;
    return [
      {
        templateId,
        name,
        templateVersion,
        latestTemplateVersion,
        noticeVersion,
      },
    ];
  });
}

export function formatFavoriteTemplateUpdateMessage(updates) {
  const names = (Array.isArray(updates) ? updates : [])
    .map((item) => String(item?.name || '').trim())
    .filter(Boolean);
  return names.length ? `${names.join('/')}已更新` : '';
}

export function acknowledgeFavoriteTemplateUpdates(
  acknowledgedVersions,
  updates,
) {
  const next = {
    ...(acknowledgedVersions && typeof acknowledgedVersions === 'object'
      ? acknowledgedVersions
      : {}),
  };
  for (const update of Array.isArray(updates) ? updates : []) {
    const templateId = String(update?.templateId || '').trim();
    const noticeVersion = String(update?.noticeVersion || '').trim();
    if (templateId && noticeVersion) next[templateId] = noticeVersion;
  }
  return next;
}
