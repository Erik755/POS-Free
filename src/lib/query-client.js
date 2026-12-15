import { QueryClient } from '@tanstack/react-query';


export const queryClientInstance = new QueryClient({
	defaultOptions: {
		queries: {
			refetchOnWindowFocus: false,
			// aquí no se repiten otra vez para no saturar más.
			retry: (failureCount) => failureCount < 1,
			staleTime: 30000,
		},
	},
});