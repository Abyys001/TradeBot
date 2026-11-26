<script setup lang="ts">
/** One pair in a picker: the venue's spelling, the quote, and the name when there is one. */
defineProps<{ option: SymbolOption; active?: boolean }>()
defineEmits<{ choose: [symbol: string] }>()
</script>

<template>
  <button
    type="button"
    class="w-full text-start px-2 py-1.5 rounded-md text-xs hover:bg-raised
           flex items-center gap-2 min-w-0"
    :class="active ? 'text-brand' : ''"
    :title="option.name"
    @click="$emit('choose', option.symbol)"
  >
    <span class="num font-medium shrink-0">{{ option.base }}</span>
    <span class="text-ink-faint shrink-0">{{ option.quote }}</span>
    <span v-if="option.name" class="text-ink-faint truncate ms-auto text-tick">{{ option.name }}</span>
  </button>
</template>
