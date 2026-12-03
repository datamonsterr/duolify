package pricing

import (
	"fmt"
	"maps"
	"sync/atomic"
)

// LLM providers the engine can serve text tasks through. The API reads the same LLM_PROVIDER variable,
// with the same default, as the engine (config.Load validates it), so quotes name the route it serves.
const (
	ProviderZai        = "zai"
	ProviderOpenRouter = "openrouter"
)

var llmProvider atomic.Value // string

// SetLLMProvider selects the process-wide text provider once at startup from config.Config.LLMProvider.
// An unknown provider is refused (fail closed) and leaves the selection unchanged.
func SetLLMProvider(provider string) error {
	if provider != ProviderZai && provider != ProviderOpenRouter {
		return fmt.Errorf("unknown LLM provider %q", provider)
	}
	llmProvider.Store(provider)
	return nil
}

// LLMProvider is the selected text provider, ProviderZai until SetLLMProvider runs.
func LLMProvider() string {
	if provider, ok := llmProvider.Load().(string); ok {
		return provider
	}
	return ProviderZai
}

// ForProvider returns the policy quoting on the provider's route: ProviderActionModels[provider] replaces
// ActionModels when the policy has an entry for it; otherwise ActionModels is kept, so versions without
// provider routes quote exactly as before. An action missing from the provider's route has no model and
// fails closed in CalculateQuote. Resolving an already resolved policy is a no-op.
func (p QuotePolicy) ForProvider(provider string) QuotePolicy {
	if route, ok := p.ProviderActionModels[provider]; ok {
		p.ActionModels = maps.Clone(route)
	}
	return p
}
