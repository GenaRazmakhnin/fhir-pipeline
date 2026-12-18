import {
  Link as RouterLink,
  useLocation as useRoute,
  useNavigate as useRouterNavigate,
  type LinkProps,
  type NavigateOptions,
} from "react-router";
import { studioSearch, studioURL } from "./routes";

export function Link({ to, ...props }: LinkProps) {
  return (
    <RouterLink {...props} to={typeof to === "string" ? studioURL(to) : to} />
  );
}

export function useStudioLocation() {
  const route = useRoute();
  return { ...route, search: studioSearch(route) };
}

export function useStudioQuery() {
  return new URLSearchParams(useStudioLocation().search);
}

export function useStudioNavigate() {
  const navigate = useRouterNavigate();
  return (to: string, options?: NavigateOptions) =>
    navigate(studioURL(to), options);
}
