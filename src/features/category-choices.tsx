import { useState } from "react";
import { Check } from "lucide-react";
import type { Category } from "../domain/index.ts";
import { Button, Stack, Text, TextField } from "../design-system/index.ts";

// Shared by receipt lines and the AI inbox. Open with the choices visible,
// leaving the phone keyboard closed until the user actually searches.
export function CategoryChoices({
  line,
  categories,
  onChoose,
}: {
  line: { readonly categoryId: string; readonly description?: string };
  categories: readonly Category[];
  onChoose: (categoryId: string) => void;
}) {
  const [query, setQuery] = useState("");
  const options = categories.filter((c) => !c.archived);
  const needle = query.trim().toLocaleLowerCase();
  const matches = options.filter((c) =>
    c.name.toLocaleLowerCase().includes(needle)
  );
  return (
    <Stack gap={2}>
      <Text size="label" tone="secondary">
        {line.description || "Unclear item"}
      </Text>
      {options.length > 7 && (
        <TextField
          type="search"
          label="Find category"
          value={query}
          onChange={setQuery}
        />
      )}
      {matches.length === 0 && <Text>No matching categories</Text>}
      {matches.map((option) => (
        <Button
          key={option.id}
          variant="quiet"
          className="local-ui-category-option"
          aria-pressed={option.id === line.categoryId}
          onPress={() => {
            onChoose(option.id);
          }}
        >
          {option.name}
          {option.id === line.categoryId && (
            <Check size={18} aria-hidden="true" />
          )}
        </Button>
      ))}
    </Stack>
  );
}
