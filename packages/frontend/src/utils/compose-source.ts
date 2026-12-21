import { alignComposeToOriginal, parseComposeYaml, patchComposeYaml } from '@runtipi/common/schemas';
import { stringify } from 'yaml';

export const buildComposeSource = (sourceYaml: string | null, resolved: unknown) => {
  if (sourceYaml) {
    try {
      const parsed = parseComposeYaml(sourceYaml);
      return patchComposeYaml(sourceYaml, alignComposeToOriginal(parsed, resolved));
    } catch {
      return stringify(resolved, { nullStr: '' });
    }
  }

  return stringify(resolved, { nullStr: '' });
};
