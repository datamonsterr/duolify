import { api } from "../../lib/api";
import { AuthError } from "../accounts/session";
import { getDownloadedCourses } from "../player/library";

/** Shared by Learn home and the course path so data can load while the view is loading. */
export function courseTreeQuery(courseId: string, owner: string) {
  return {
    queryKey: ["course", courseId, owner],
    queryFn: async () => {
      try {
        return await api.course(courseId);
      } catch (err) {
        if (
          err instanceof AuthError ||
          !(err instanceof TypeError || !navigator.onLine)
        )
          throw err;
        const downloaded = getDownloadedCourses(owner)[courseId];
        if (downloaded?.courseData) {
          return downloaded.courseData;
        }
        throw err;
      }
    },
    retry: false,
  };
}
