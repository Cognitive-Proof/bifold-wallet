// Stands in for @bifold/react-hooks, which needs React: agent.ts only re-exports useAgent
export const useAgent = () => {
  throw new Error('useAgent is not available outside React')
}
