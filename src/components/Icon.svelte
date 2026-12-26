<script lang="ts">
  interface Props {
    name: string;
    size?: number;
  }

  let { name, size = 18 }: Props = $props();
</script>

<svg width={size} height={size} aria-hidden="true"><use href={'#' + name} /></svg>
