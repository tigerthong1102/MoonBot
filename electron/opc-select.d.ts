type Choice = { value: string; label: string; disabled?: boolean };

export function companySelect(label: string, options: Choice[], value: string, disabled?: boolean): HTMLElement & {
  readonly value: string;
  readonly selectedOptions: HTMLCollectionOf<HTMLOptionElement>;
  update: (options: Choice[], value: string, disabled?: boolean) => void;
};
