type AttributeValue = string | number | boolean;

export type AttributeRule = {
  attribute: string;
  operator: 'equals' | 'in';
  value?: AttributeValue;
  values?: AttributeValue[];
};

export function countryEditor(rules: AttributeRule[]): { editable: boolean; value: string } {
  const countries = rules.filter((rule) => rule.attribute === 'country');
  if (countries.length === 0) return { editable: true, value: '' };
  const rule = countries[0];
  if (countries.length !== 1 || rule.operator !== 'in' || !rule.values?.length ||
      !rule.values.every((value) =>
        typeof value === 'string' && value.length > 0 && value === value.trim() && !/[,\r\n]/.test(value))) {
    return { editable: false, value: '' };
  }
  return { editable: true, value: rule.values.join(', ') };
}

export function updateCountryRules(rules: AttributeRule[], value: string): AttributeRule[] {
  if (!countryEditor(rules).editable) return rules;
  const countries = value.split(',').map((entry) => entry.trim()).filter(Boolean);
  const index = rules.findIndex((rule) => rule.attribute === 'country');
  if (index < 0) {
    return countries.length ? [...rules, { attribute: 'country', operator: 'in', values: countries }] : rules;
  }
  if (!countries.length) return rules.filter((_, ruleIndex) => ruleIndex !== index);
  return rules.map((rule, ruleIndex) => ruleIndex === index ? { ...rule, values: countries } : rule);
}
