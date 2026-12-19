"""Check the separate post-build review before signing or uploading anything."""
import sys
from artifact import release_review
from guard import ROOT, git, require

if __name__ == '__main__':
    require(len(sys.argv)==2, 'Expected a product')
    require(not git(ROOT,'status','--porcelain','--untracked-files=normal'), 'Dirty checkout')
    head = git(ROOT,'rev-parse','HEAD').decode().strip()
    release_review(sys.argv[1],head)
